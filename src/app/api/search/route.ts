import { after, NextResponse, type NextRequest } from "next/server";
import { liveDatabase, livePipelineDatabase } from "@/lib/db";
import { readProviderEnv } from "@/lib/env";
import {
  ACCESS_COOKIE,
  ACCESS_COOKIE_OPTIONS,
  errorKind,
  openLivePage,
  openLiveSearch,
  runLivePage,
  runLiveSearch,
  type Opened,
  type OpenedMore,
} from "@/lib/live-search";

// Vercel's Hobby plan allows a function up to 300 seconds (checked 2026-12-17). A search takes 10
// to 35 seconds and starts no paid call after 90 (SEARCH_TIME_LIMIT_MS); this leaves calls still
// in flight then time to finish and the search time to be logged.
export const maxDuration = 150;

// Runs one live search for the visitor whose access link set the cookie, sent as { query }, or a
// page of more people of one of their searches, sent as { searchId, have } (Show more), and
// streams its stages back as lines of JSON (see LiveEvent), so the page can draw each as it ends.
// A plain streamed response is the simplest way to send several parts of one answer from a Vercel
// function.
export async function POST(request: NextRequest) {
  // A form on another site cannot send JSON without the browser asking this site first, which it
  // never allows, so this keeps other sites from searching with a visitor's cookie.
  if (request.headers.get("content-type") !== "application/json") {
    return Response.json({ message: "Send the search as JSON." }, { status: 415 });
  }
  const anthropicKey = readProviderEnv("anthropic", process.env);
  const voyageKey = readProviderEnv("voyage", process.env);
  if (!anthropicKey.ok || !voyageKey.ok) throw new Error("Live search needs ANTHROPIC_API_KEY and VOYAGE_API_KEY");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ message: "The search was sent in a form the site could not read. Reload the page and try again." }, { status: 400 });
  }
  const key = request.cookies.get(ACCESS_COOKIE)?.value;
  let opened: Opened | OpenedMore;
  try {
    if (typeof body === "object" && body !== null && "searchId" in body) {
      opened = await openLivePage(liveDatabase(), key, body.searchId, "have" in body ? body.have : undefined);
    } else {
      const query = typeof body === "object" && body !== null && "query" in body ? body.query : undefined;
      opened = await openLiveSearch(liveDatabase(), key, query);
    }
  } catch (error) {
    console.error(`A live search could not start: ${errorKind(error)}`);
    return Response.json({ message: "The search could not start. Try again in a minute." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
  if (!opened.ok) {
    const refusal = NextResponse.json({ message: opened.message }, { status: opened.status, headers: { "Cache-Control": "no-store" } });
    // A key that no longer works is dropped, so the page shows the locked box from the next visit.
    if (opened.status === 403) refusal.cookies.set(ACCESS_COOKIE, "", { ...ACCESS_COOKIE_OPTIONS, maxAge: 0 });
    return refusal;
  }

  const id = "search" in opened ? opened.search.id : opened.page.id;
  const deps = { pipeline: livePipelineDatabase(), live: liveDatabase(), fetch, anthropicKey: anthropicKey.value, voyageKey: voyageKey.value };
  // The visitor has left when the request is aborted or the page stops reading the stream.
  const streamCancelled = new AbortController();
  const visitorLeft = AbortSignal.any([request.signal, streamCancelled.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: object) => {
        if (!visitorLeft.aborted) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      const served = (async () => {
        try {
          await ("search" in opened ? runLiveSearch(deps, opened.search, send, visitorLeft) : runLivePage(deps, opened.page, send, visitorLeft));
          if (!visitorLeft.aborted) controller.close();
        } catch (error) {
          // Only writing the log can fail here. The page sees the stream break and says so. The
          // stream fails with a new error, as the database's could quote the search.
          console.error(`Live search ${id} could not be logged: ${errorKind(error)}`);
          controller.error(new Error(`Live search ${id} could not be logged`));
        }
      })();
      // On Vercel the function ends the moment the visitor leaves (supportsCancellation in
      // vercel.json, which makes request.signal fire then). This keeps it running until the search
      // has let its calls in flight finish and logged its end, and then until its trace has been
      // sent to Langfuse, which the function would otherwise be frozen before sending.
      after(async () => {
        await served;
        try {
          await globalThis.langfuseSpanProcessor?.forceFlush();
        } catch (error) {
          console.error(`Live search ${id}'s trace could not be sent: ${errorKind(error)}`);
        }
      });
      await served;
    },
    cancel() {
      streamCancelled.abort();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}
