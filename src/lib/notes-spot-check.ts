import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { z } from "zod";
import type { Database } from "./db";
import type { NoteInput } from "./notes";
import { compareReading, NoteReading, READING_INSTRUCTIONS, READING_SCHEMA, type Finding } from "./notes-reading";
import { ANTHROPIC_VERSION, postWithRetry } from "./http";
import { anthropicCostUsd } from "./prices";
import { paidCall, type Job } from "./spend";

export const SPOT_CHECK_MODEL = "claude-haiku-5-5";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
// Thinking counts toward this, so it leaves room for that and the reading.
const MAX_REPLY_TOKENS = 16_000;
// Haiku 5.5 thinks by default. With thinking off at low effort it flagged 89 of the 200 sample
// notes, 33 of them for a figure the note calls pay; thinking first at its default effort it
// flagged 28, none for pay, and still caught 67 of 68 known wrong, lost or added facts.
const EFFORT = "medium";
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
type Cached = z.infer<typeof Cached>;

// Reads each note once with Haiku, which sees the note and never its plan, into the same reading
// the notes job's blind check makes, so compareReading judges both the same way. Readings are kept
// on disk by the note's text, so a rerun pays only for notes it has not read. A note that cannot be
// read is reported and the rest go on. Anything else, such as the budget, the ledger or the disk,
// stops new calls; the calls already made finish and their readings are returned.
export async function runSpotCheck(deps: SpotCheckDeps, notes: SpotNote[]): Promise<{ results: SpotResult[]; unread: number; stoppedBy: string | null }> {
  await mkdir(deps.cacheDir, { recursive: true });
  const results: SpotResult[] = [];
  const failures: string[] = [];
  let stoppedBy: string | null = null;
  let next = 0;
  const worker = async () => {
    while (next < notes.length && stoppedBy === null) {
      const note = notes[next++];
      if (!note) return;
      try {
        results.push(await readNote(deps, note));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof NoteUnreadable) failures.push(`person ${note.personId} note ${note.seq}: ${message}`);
        else stoppedBy ??= message;
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  for (const failure of failures) deps.job.log(`[${deps.job.name}] could not read ${failure}`);
  if (stoppedBy !== null) deps.job.log(`[${deps.job.name}] stopped: ${stoppedBy}`);
  const order = (result: SpotResult) => result.note.personId * 100 + result.note.seq;
  return { results: results.sort((a, b) => order(a) - order(b)), unread: notes.length - results.length, stoppedBy };
}

// What the spot check finds in a note: facts that leaked in or got lost. Whether a sentence reads
// clearly is a matter of style, which the notes job's own reading gates. Haiku also lists a job
// with no function and no level, such as "her current job": that states no fact (a company name
// that should not be there is the word scan's to find).
export function spotFindings(reading: NoteReading, note: NoteInput, name: string): Finding[] {
  const jobs = reading.jobs.filter((job) => job.function !== "not stated" || job.level !== "not stated");
  return compareReading({ ...reading, jobs }, note, name).filter((finding) => finding.kind !== "unclear sentence");
}

// The reply to one note could not be used; other notes can still be read.
class NoteUnreadable extends Error {}

async function readNote(deps: SpotCheckDeps, note: SpotNote): Promise<SpotResult> {
  const user = `A ${note.kind === "call" ? "summary of a phone call" : "note"} about ${note.name}, written on ${note.writtenOn}:\n\n${note.text}`;
  const body = JSON.stringify({
    model: SPOT_CHECK_MODEL,
    max_tokens: MAX_REPLY_TOKENS,
    output_config: { effort: EFFORT, format: { type: "json_schema", schema: READING_SCHEMA } },
    system: READING_INSTRUCTIONS,
    messages: [{ role: "user", content: user }],
  });
  const key = createHash("sha256").update(body).digest("hex").slice(0, 16);
  const path = join(deps.cacheDir, `${note.personId}-${note.seq}-${key}.json`);
  const cached = await readFile(path, "utf8").then(
    (text) => Cached.parse(JSON.parse(text)),
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (cached) return { note, ...cached };

  // A token is never shorter than one byte, so the request's bytes bound its input tokens.
  const inputBound = Buffer.byteLength(body, "utf8") + SCHEMA_PROMPT_ALLOWANCE;
  const maxCostUsd = anthropicCostUsd(SPOT_CHECK_MODEL, { input_tokens: inputBound, output_tokens: MAX_REPLY_TOKENS }, "standard");

  // The reading is saved before the ledger is settled, so a paid reading survives a ledger error.
  const result = await paidCall<Cached | NoteUnreadable>(deps.db, deps.job, { provider: "anthropic", model: SPOT_CHECK_MODEL, maxCostUsd }, async () => {
    const reply = await postWithRetry(deps.fetch, ANTHROPIC_URL, { "x-api-key": deps.apiKey, "anthropic-version": ANTHROPIC_VERSION }, body, {
      retries: MAX_RETRIES,
      retryOn: (status) => status === 429 || status >= 500,
      timeoutMs: CALL_TIMEOUT_MS,
      sleep: deps.sleep,
    });
    if (reply.status !== 200) throw new NoteUnreadable(`HTTP ${reply.status}`);
    const message = MessageReply.safeParse(safeJson(reply.text));
    if (!message.success) throw new NoteUnreadable("the response is not a message");
    const costUsd = anthropicCostUsd(SPOT_CHECK_MODEL, message.data.usage, "standard");
    const reading = NoteReading.safeParse(safeJson(message.data.content.find((block) => block.type === "text")?.text ?? ""));
    if (message.data.stop_reason !== "end_turn" || !reading.success) {
      return { value: new NoteUnreadable(`the reading stopped with ${message.data.stop_reason ?? "no reason"} or is not a reading`), costUsd };
    }
    const value = { reading: reading.data, costUsd };
    await writeFile(`${path}.tmp`, JSON.stringify(value));
    await rename(`${path}.tmp`, path);
    return { value, costUsd };
  });
  if (result instanceof NoteUnreadable) throw result;
  return { note, ...result };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
