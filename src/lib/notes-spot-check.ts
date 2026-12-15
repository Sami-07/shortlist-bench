import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { z } from "zod";
import type { Database } from "./db";
import { NoteReading, READING_INSTRUCTIONS, READING_SCHEMA } from "./notes-reading";
import { anthropicCostUsd } from "./prices";
import { BudgetExceededError, paidCall, type Job } from "./spend";

export const SPOT_CHECK_MODEL = "claude-haiku-5-5";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2026-10-21";
const MAX_REPLY_TOKENS = 1024;
// Structured outputs add a system prompt of their own, of unpublished size, to every request.
const SCHEMA_PROMPT_ALLOWANCE = 2000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_RETRIES = 6;
const CONCURRENCY = 4;
// A note as the product stores it, for the spot check to read.
export type SpotNote = { personId: number; seq: number; name: string; writtenOn: string; kind: "note" | "call"; text: string };
export type SpotResult = { note: SpotNote; reading: NoteReading; costUsd: number };
export type SpotCheckDeps = { db: Kysely<Database>; fetch: typeof globalThis.fetch; apiKey: string; cacheDir: string; job: Job; sleep?: (ms: number) => Promise<void> };

const MessageReply = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  stop_reason: z.string().nullable(),
  usage: z.object({
    input_tokens: z.number(),
    output_tokens: z.number(),
    cache_creation_input_tokens: z.number().nullish(),
    cache_read_input_tokens: z.number().nullish(),
  }),
});
const Cached = z.object({ reading: NoteReading, costUsd: z.number() });

// Reads each note once with Haiku, which sees the note and never its plan, into the same reading
// the notes job's blind check makes, so compareReading judges both the same way. Readings are kept on
// disk by the note's text, so a rerun pays only for notes it has not read. A failed note is
// reported and the rest go on; running out of budget stops the run.
export async function runSpotCheck(deps: SpotCheckDeps, notes: SpotNote[]): Promise<SpotResult[]> {
  await mkdir(deps.cacheDir, { recursive: true });
  const results: SpotResult[] = [];
  const failures: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < notes.length) {
      const note = notes[next++];
      if (!note) return;
      try {
        results.push(await readNote(deps, note));
      } catch (error) {
        if (error instanceof BudgetExceededError) throw error;
        failures.push(`person ${note.personId} note ${note.seq}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  for (const failure of failures) deps.job.log(`[${deps.job.name}] could not read ${failure}`);
  const order = (result: SpotResult) => result.note.personId * 100 + result.note.seq;
  return results.sort((a, b) => order(a) - order(b));
}

async function readNote(deps: SpotCheckDeps, note: SpotNote): Promise<SpotResult> {
  const user = `A ${note.kind === "call" ? "summary of a phone call" : "note"} about ${note.name}, written on ${note.writtenOn}:\n\n${note.text}`;
  const key = createHash("sha256").update(JSON.stringify([SPOT_CHECK_MODEL, READING_INSTRUCTIONS, READING_SCHEMA, user])).digest("hex").slice(0, 16);
  const path = join(deps.cacheDir, `${note.personId}-${note.seq}-${key}.json`);
  const cached = await readFile(path, "utf8").then(
    (text) => Cached.parse(JSON.parse(text)),
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (cached) return { note, ...cached };

  const body = {
    model: SPOT_CHECK_MODEL,
    max_tokens: MAX_REPLY_TOKENS,
    thinking: { type: "disabled" },
    output_config: { effort: "low", format: { type: "json_schema", schema: READING_SCHEMA } },
    system: READING_INSTRUCTIONS,
    messages: [{ role: "user", content: user }],
  };
  const sent = JSON.stringify(body);
  // A token is never shorter than one byte, so the request's bytes bound its input tokens.
  const inputBound = Buffer.byteLength(sent, "utf8") + SCHEMA_PROMPT_ALLOWANCE;
  const maxCostUsd = anthropicCostUsd(SPOT_CHECK_MODEL, { input_tokens: inputBound, output_tokens: MAX_REPLY_TOKENS }, "standard");
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const result = await paidCall(deps.db, deps.job, { provider: "anthropic", model: SPOT_CHECK_MODEL, maxCostUsd }, async () => {
    for (let retry = 0; ; retry++) {
      const response = await deps.fetch(ANTHROPIC_URL, {
        method: "POST",
        headers: { "x-api-key": deps.apiKey, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
        body: sent,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      const text = await response.text();
      if ((response.status === 429 || response.status >= 500) && retry < MAX_RETRIES) {
        const after = Number(response.headers.get("retry-after"));
        await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : 2 ** retry * 1000);
        continue;
      }
      if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
      const message = MessageReply.parse(JSON.parse(text));
      const costUsd = anthropicCostUsd(SPOT_CHECK_MODEL, message.usage, "standard");
      if (message.stop_reason !== "end_turn") throw new Error(`the reading stopped with ${message.stop_reason ?? "no reason"}`);
      const reading = NoteReading.parse(JSON.parse(message.content.find((block) => block.type === "text")?.text ?? ""));
      return { value: { reading, costUsd }, costUsd };
    }
  });
  await writeFile(`${path}.tmp`, JSON.stringify(result));
  await rename(`${path}.tmp`, path);
  return { note, ...result };
}
