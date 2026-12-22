import { LangfuseSpanProcessor } from "@langfuse/otel";
import { InMemorySpanExporter, NodeTracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace-node";
import { SpanStatusCode } from "@opentelemetry/api";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAccessKey, DEFAULT_DAILY_SEARCHES } from "./access-keys";
import { embedChunks } from "./embed";
import { generateFirm, writeFirm, type Firm } from "./firm";
import { openLivePage, openLiveSearch, runLivePage, runLiveSearch, type LiveEvent, type LiveSearchDeps } from "./live-search";
import { openTestDatabases } from "../test-helpers/test-database";
import { fixture } from "../test-helpers/test-firm";
import { fakeVoyage } from "../test-helpers/test-voyage";
import { voyageClient } from "./voyage";

// Tracing is on for this whole file: Langfuse's own span processor, registered as the site
// registers it, with only its exporter replaced, so a test reads what Langfuse would be sent. The
// registration is global to the process, which is why these tests have a file of their own.
const exporter = new InMemorySpanExporter();
const processor = new LangfuseSpanProcessor({ exporter, exportMode: "immediate", mediaUploadEnabled: false });
new NodeTracerProvider({ spanProcessors: [processor] }).register();

const QUERY = "fintech engineering leaders";
const PARSE_USAGE = { input_tokens: 2000, output_tokens: 100, cache_creation_input_tokens: 40, cache_read_input_tokens: 300 };
const CHECK_USAGE = { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

// The Messages API as live-search.test.ts fakes it, in the shape it answered on 2026-12-16: the
// parse request reads every query as one fintech must-have. The check passes Mei Tanaka on a quote
// her record holds and fails everyone else with nothing quoted. answer can replace any reply.
function fakeAnthropic(body: string, answer: (body: string) => Response | null): Response {
  const reply = (text: string, usage: typeof PARSE_USAGE) =>
    new Response(JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn", usage }), { status: 200 });
  const replaced = answer(body);
  if (replaced) return replaced;
  // Only the parse request has its instructions as one string.
  if (typeof z.object({ system: z.unknown() }).parse(JSON.parse(body)).system === "string") {
    return reply(JSON.stringify({ criteria: [{ field: "industry", value: ["fintech"], must_have: true }] }), PARSE_USAGE);
  }
  const passes = body.includes("Person: Mei Tanaka");
  return reply(JSON.stringify({ checks: [{ criterion: 1, source: passes ? "profile" : "", quote: passes ? "Kestrel Labs" : "", pass: passes }] }), CHECK_USAGE);
}

// The fixture firm, or the one given, embedded, with an active key, and a fetch that sends Anthropic's requests to
// fakeAnthropic and Voyage's to fakeVoyage. What embedding the firm exported is dropped, so a test
// reads only its own searches.
async function setUp({
  anthropicAnswer = () => null,
  voyageAnswer,
  firm = fixture,
}: { anthropicAnswer?: (body: string) => Response | null; voyageAnswer?: (url: string) => Response | null; firm?: Firm } = {}) {
  const databases = await openTestDatabases();
  await writeFirm(databases.owner, firm, []);
  const voyage = fakeVoyage();
  const embedJob = { name: "embed", budgetUsd: 1, log: () => {} };
  await embedChunks({ db: databases.owner, voyage: voyageClient({ fetch: voyage.fetch, apiKey: "k", ledger: databases.owner, job: embedJob, tier: "1" }), log: () => {} }, { personIds: null });
  const key = await createAccessKey(databases.owner, "test-a", DEFAULT_DAILY_SEARCHES);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://api.anthropic.com/v1/messages") return fakeAnthropic(String(init?.body), anthropicAnswer);
    return voyageAnswer?.(url) ?? voyage.fetch(input, init);
  };
  const deps: LiveSearchDeps = { pipeline: databases.pipeline, live: databases.live, fetch, anthropicKey: "a", voyageKey: "v" };
  await processor.forceFlush();
  exporter.reset();
  return { ...databases, key, deps };
}

// Opens and runs a search to its end, returning what it streamed and what it exported.
async function search(deps: LiveSearchDeps, key: string) {
  const opened = await openLiveSearch(deps.live, key, QUERY);
  if (!opened.ok) throw new Error(opened.message);
  const events: LiveEvent[] = [];
  await runLiveSearch(deps, opened.search, (event) => events.push(event), new AbortController().signal);
  await processor.forceFlush();
  return { searchId: opened.search.id, events, spans: exporter.getFinishedSpans() };
}

function doneOf(events: LiveEvent[]) {
  const done = events.at(-1);
  if (done?.stage !== "done") throw new Error("The search did not finish");
  return done;
}

// An observation's attribute, as the Langfuse SDK names it on the span and encodes it: text as it
// is, anything else as JSON.
const attribute = (span: ReadableSpan, name: string) => span.attributes[`langfuse.observation.${name}`];
const json = (value: unknown): unknown => JSON.parse(String(value));

function rootOf(spans: ReadableSpan[]) {
  const roots = spans.filter((span) => span.parentSpanContext === undefined);
  if (roots.length !== 1 || !roots[0]) throw new Error(`Exported ${roots.length} roots`);
  return roots[0];
}

describe("a live search's trace", () => {
  it("is one trace under one root named for the search, which holds the query and how the search ended", async () => {
    const { key, deps, close } = await setUp();

    const { events, spans } = await search(deps, key);

    const done = doneOf(events);
    const root = rootOf(spans);
    expect(root.name).toBe("live-search");
    expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1);
    const exported = new Set(spans.map((span) => span.spanContext().spanId));
    expect(spans.filter((span) => span !== root).every((span) => exported.has(span.parentSpanContext?.spanId ?? ""))).toBe(true);
    expect(attribute(root, "type")).toBe("span");
    expect(attribute(root, "input")).toBe(QUERY);
    const output = z.object({ costUsd: z.number() }).loose().parse(json(attribute(root, "output")));
    expect(output).toMatchObject({ outcome: "done", found: 4, checked: 4, passed: 1, remaining: 0, latencyMs: done.latencyMs });
    expect(output.costUsd).toBeCloseTo(done.usage.reduce((sum, call) => sum + call.costUsd, 0), 12);
    await close();
  });

  it("holds each step as an observation of its type: the parse, the two lanes with the embedding inside the notes lane, the merge, and the check with one generation per person", async () => {
    const { key, deps, close } = await setUp();

    const { events, spans } = await search(deps, key);

    const done = doneOf(events);
    const nameOf = new Map(spans.map((span) => [span.spanContext().spanId, span.name]));
    const steps = spans.map((span) => [span.name, attribute(span, "type"), nameOf.get(span.parentSpanContext?.spanId ?? "") ?? null]);
    expect(steps.toSorted()).toEqual(
      [
        ["live-search", "span", null],
        ["parse-query", "generation", "live-search"],
        ["structured-lane", "retriever", "live-search"],
        ["notes-lane", "retriever", "live-search"],
        ["embed-query", "embedding", "notes-lane"],
        ["merge", "span", "live-search"],
        ["criteria-check", "span", "live-search"],
        ...new Array<string[]>(4).fill(["check-person", "generation", "criteria-check"]),
      ].toSorted(),
    );
    const named = (name: string) => {
      const found = spans.find((span) => span.name === name);
      if (!found) throw new Error(`No ${name} was exported`);
      return found;
    };
    const { criteria, lanes } = done.detail;
    // Only Lars Jensen (2) and Mei Tanaka (3) have a seat at a fintech; the notes lane ranks everyone.
    expect(lanes.structured.toSorted()).toEqual([2, 3]);
    expect(json(attribute(named("structured-lane"), "input"))).toEqual(criteria);
    expect(json(attribute(named("structured-lane"), "output"))).toEqual({ count: 2, personIds: lanes.structured });
    expect(attribute(named("notes-lane"), "input")).toBe(QUERY);
    expect(json(attribute(named("notes-lane"), "output"))).toEqual({ count: 4, personIds: lanes.notes });
    expect(attribute(named("embed-query"), "model.name")).toBe("voyage-4");
    expect(json(attribute(named("embed-query"), "input"))).toEqual([QUERY]);
    expect(json(attribute(named("embed-query"), "output"))).toEqual({ dimensions: 512 });
    expect(json(attribute(named("embed-query"), "usage_details"))).toEqual({ input: 3 });
    expect(json(attribute(named("merge"), "input"))).toEqual({ structured: 2, notes: 4 });
    expect(json(attribute(named("merge"), "output"))).toEqual({ pool: 4 });
    expect(json(attribute(named("criteria-check"), "input"))).toEqual({ criteria, people: 4 });
    expect(json(attribute(named("criteria-check"), "output"))).toEqual({ checked: 4, passed: 1 });
    const checkedIds = spans.filter((span) => span.name === "check-person").map((span) => json(attribute(span, "metadata.personId")));
    expect(checkedIds.toSorted()).toEqual(done.detail.checked.map((person) => person.personId).toSorted());
    await close();
  });

  it("holds each model call's request, reply, model, settings and tokens, the input tokens without the cached ones", async () => {
    const { key, deps, close } = await setUp();

    const { spans } = await search(deps, key);

    const parse = spans.find((span) => span.name === "parse-query");
    const check = spans.find((span) => span.name === "check-person" && attribute(span, "metadata.personId") === "3");
    if (!parse || !check) throw new Error("The parse or Mei Tanaka's check was not exported");
    expect(attribute(parse, "model.name")).toBe("claude-haiku-5-5");
    expect(json(attribute(parse, "model.parameters"))).toEqual({ max_tokens: 4000, effort: "low" });
    expect(json(attribute(parse, "input"))).toEqual({
      system: expect.stringMatching(/^You /),
      messages: [{ role: "user", content: `Search: ${JSON.stringify(QUERY)}` }],
    });
    expect(json(attribute(parse, "output"))).toEqual({ criteria: [{ field: "industry", value: ["fintech"], must_have: true }] });
    expect(json(attribute(parse, "usage_details"))).toEqual({ input: 2000, output: 100, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 });

    expect(attribute(check, "model.name")).toBe("claude-haiku-5-5");
    expect(json(attribute(check, "model.parameters"))).toEqual({ max_tokens: 5000, effort: "medium", thinking: "adaptive" });
    expect(json(attribute(check, "input"))).toEqual({
      system: [
        { type: "text", text: expect.stringMatching(/^You check one person/), cache_control: { type: "ephemeral" } },
        { type: "text", text: expect.stringContaining(JSON.stringify(QUERY)), cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: expect.stringMatching(/^Person: Mei Tanaka/) }],
    });
    expect(json(attribute(check, "output"))).toEqual({ checks: [{ criterion: 1, source: "profile", quote: "Kestrel Labs", pass: true }] });
    expect(json(attribute(check, "usage_details"))).toEqual({ input: 1000, output: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
    expect(json(attribute(check, "metadata.outcome"))).toBe("checked");
    await close();
  });

  it("holds on its model calls and its embedding the costs the search reports to the page", async () => {
    const { key, deps, close } = await setUp();

    const { events, spans } = await search(deps, key);

    const costs = spans.flatMap((span) => {
      const cost = attribute(span, "cost_details");
      return cost === undefined ? [] : [z.object({ total: z.number() }).strict().parse(json(cost)).total];
    });
    expect(costs).toHaveLength(6);
    expect(costs.every((cost) => cost > 0)).toBe(true);
    expect(costs.reduce((sum, cost) => sum + cost, 0)).toBeCloseTo(doneOf(events).usage.reduce((sum, call) => sum + call.costUsd, 0), 12);
    await close();
  });

  it("names its trace, tags it as a search, and puts the search's session and its row in the log on every observation", async () => {
    const { key, deps, close } = await setUp();

    const { searchId, spans } = await search(deps, key);

    expect(spans).toHaveLength(11);
    for (const span of spans) {
      expect(span.attributes).toMatchObject({
        "langfuse.trace.name": "live-search",
        "langfuse.trace.tags": ["search"],
        "session.id": `live-search-${searchId}`,
        "langfuse.trace.metadata.searchLogId": String(searchId),
      });
    }
    await close();
  });

  it("marks the step a provider failed in and the root as errors, and tells the visitor what it told them before", async () => {
    const voyageAnswer = (url: string) => (url.endsWith("/embeddings") ? new Response("upstream down", { status: 400 }) : null);
    const { key, deps, close } = await setUp({ voyageAnswer });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { events, spans } = await search(deps, key);
    vi.restoreAllMocks();

    expect(events.at(-1)).toEqual({
      stage: "failed",
      message: "A service the search relies on failed, so the search stopped. It does not count toward this link's searches. Try again in a minute.",
    });
    const root = rootOf(spans);
    expect(attribute(root, "level")).toBe("ERROR");
    expect(attribute(root, "status_message")).toBe("failed: Error");
    expect(json(attribute(root, "output"))).toMatchObject({ outcome: "failed" });
    const failed = spans.filter((span) => span.status.code === SpanStatusCode.ERROR).map((span) => span.name);
    expect(failed.toSorted()).toEqual(["embed-query", "notes-lane"]);
    expect(spans.find((span) => span.name === "embed-query")?.status.message).toBe("Voyage voyage-4 answered HTTP 400: upstream down");
    expect(spans.map((span) => span.name).toSorted()).toEqual(["embed-query", "live-search", "notes-lane", "parse-query", "structured-lane"]);
    await close();
  });

  it("marks a check that got no answer as an error on that person's generation alone, and the search still finishes", async () => {
    const { key, deps, close } = await setUp({
      anthropicAnswer: (body) => {
        // What Node's fetch throws when the connection drops before the reply.
        if (body.includes("Person: Mei Tanaka")) throw new TypeError("fetch failed");
        return null;
      },
    });

    const { events, spans } = await search(deps, key);

    expect(doneOf(events).detail.checked.map((person) => person.outcome).toSorted()).toEqual(["checked", "checked", "checked", "failed"]);
    const checks = spans.filter((span) => span.name === "check-person");
    const errors = checks.filter((span) => attribute(span, "level") === "ERROR");
    expect(checks).toHaveLength(4);
    const [error] = errors;
    if (!error || errors.length !== 1) throw new Error(`${errors.length} checks were marked as errors`);
    expect(attribute(error, "metadata.personId")).toBe("3");
    expect(attribute(error, "status_message")).toMatch(/^no answer: /);
    expect(json(attribute(error, "metadata.outcome"))).toBe("failed");
    expect(spans.filter((span) => span.status.code === SpanStatusCode.ERROR || (span.name !== "check-person" && attribute(span, "level") !== undefined))).toEqual([]);
    expect(json(attribute(rootOf(spans), "output"))).toMatchObject({ outcome: "done", checked: 4, passed: 0 });
    await close();
  });
});

describe("a Show more page's trace", () => {
  it("is a trace of its own, in its search's session, holding the check of the page's people", async () => {
    const { key, deps, close } = await setUp({ firm: generateFirm({ seed: 1, size: 60, briefs: [] }) });
    const { searchId, events } = await search(deps, key);
    exporter.reset();
    const opened = await openLivePage(deps.live, key, searchId, 50);
    if (!opened.ok) throw new Error(opened.message);

    await runLivePage(deps, opened.page, () => {}, new AbortController().signal);
    await processor.forceFlush();

    const spans = exporter.getFinishedSpans();
    const root = rootOf(spans);
    const people = opened.page.personIds.length;
    expect(people).toBe(doneOf(events).remaining);
    expect(spans.map((span) => span.name).toSorted()).toEqual([...new Array<string>(people).fill("check-person"), "criteria-check", "live-page"]);
    expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1);
    expect(attribute(root, "input")).toBe(QUERY);
    expect(json(attribute(root, "output"))).toMatchObject({ outcome: "done", checked: people, passed: 0, remaining: 0 });
    expect(opened.page.id).not.toBe(searchId);
    for (const span of spans) {
      expect(span.attributes).toMatchObject({
        "langfuse.trace.name": "live-page",
        "langfuse.trace.tags": ["show-more"],
        "session.id": `live-search-${searchId}`,
        "langfuse.trace.metadata.searchLogId": String(opened.page.id),
      });
    }
    await close();
  });
});
