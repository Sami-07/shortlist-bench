import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { z } from "zod";
import type { Database } from "./db";
import { notePlanProblem, type Firm } from "./firm";
import { noteChunks, notesInput, notesPrompt, PROMPT_VERSION, saveNotes, type NotesInput, type WrittenNote } from "./notes";
import { deepseekCostUsd } from "./prices";
import { BudgetExceededError, paidCall, type Job } from "./spend";

export const NOTES_MODEL = "deepseek-ai/deepseek-v4.1-flash-1214";
const HIVE_URL = "https://api-cdn.thehive.ai/api/v3/chat/completions";
// Four notes of at most 150 words, in json, stay well under this.
const MAX_REPLY_TOKENS = 2000;
const REQUEST_TIMEOUT_MS = 120_000;
// Bad replies tried per person and prompt before the person is reported, not retried.
const MAX_ATTEMPTS = 3;
const MAX_RATE_LIMIT_RETRIES = 6;
const MIN_WORDS = 40;
const MAX_WORDS = 150;

export type NotesJobDeps = {
  db: Kysely<Database>;
  firm: Firm;
  fetch: typeof globalThis.fetch;
  apiKey: string;
  // Raw responses for this firm's seed. Kept out of git and out of the database.
  rawDir: string;
  job: Job;
  sleep?: (ms: number) => Promise<void>;
};

export type NotesJobOptions = {
  personIds: number[];
  // Write again the people whose notes came from an older prompt.
  rewrite: boolean;
  // Hive allows 5 requests a second by default.
  requestsPerSecond?: number;
  // A call took about 12 seconds in the sample, so 64 calls in flight are needed to reach 4 a
  // second; the rate limit, not this, sets the pace.
  concurrency?: number;
};

export type NotesJobReport = {
  written: number[];
  rebuilt: number[];
  unchanged: number;
  failed: { personId: number; problems: string[] }[];
  // People whose stored notes were written from other facts: their plan changed since.
  stale: number[];
  // Calls whose reply never arrived or was never saved. Each may have been billed.
  lostReplies: number;
};

// One paid call for a person. Written to disk before the call is made and again when its reply
// arrives, so a crash in between leaves a record of a call that may have been billed.
const Attempt = z.object({
  startedAt: z.string(),
  promptVersion: z.string(),
  inputHash: z.string(),
  reply: z.object({ status: z.number(), body: z.string(), costUsd: z.number() }).optional(),
  error: z.string().optional(),
  problems: z.array(z.string()).optional(),
});
export type Attempt = z.infer<typeof Attempt>;
const RawRecord = z.object({ personId: z.number(), attempts: z.array(Attempt) });
export type RawRecord = z.infer<typeof RawRecord>;

export class OutOfCreditError extends Error {
  override name = "OutOfCreditError";
}

// Writes notes for each person, one call per person, resumable at any point:
// - A person counts as done once a good reply is saved on disk. A rerun never calls for them
//   again, and only rewrites their note chunks if the database lost them.
// - Blank, malformed, cut-off or wrong-length replies are retried, up to three per person and
//   prompt, then reported. Nothing is accepted quietly.
export async function runNotesJob(deps: NotesJobDeps, options: NotesJobOptions): Promise<NotesJobReport> {
  const { db, firm, rawDir } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  await mkdir(rawDir, { recursive: true });
  const releaseLock = await takeLock(rawDir);
  try {
    const problem = await notePlanProblem(db, firm, options.personIds);
    if (problem) throw new Error(`The firm in the database does not match the firm these notes are for: ${problem}`);

    const stored = new Map<number, string[]>();
    for (let i = 0; i < options.personIds.length; i += 1000) {
      const rows = await db
        .selectFrom("visible.chunk")
        .select(["person_id", "body"])
        .where("kind", "=", "note")
        .where("person_id", "in", options.personIds.slice(i, i + 1000))
        .orderBy("person_id")
        .orderBy("note_seq")
        .execute();
      for (const row of rows) stored.set(row.person_id, [...(stored.get(row.person_id) ?? []), row.body]);
    }

    const report: NotesJobReport = { written: [], rebuilt: [], unchanged: 0, failed: [], stale: [], lostReplies: 0 };
    const interval = 1000 / (options.requestsPerSecond ?? 4);
    let nextStart = 0;
    const waitTurn = async () => {
      const now = Date.now();
      const at = Math.max(now, nextStart);
      nextStart = at + interval;
      if (at > now) await sleep(at - now);
    };

    const ask = async (input: NotesInput, record: RawRecord, attempt: Attempt): Promise<void> => {
      const prompt = notesPrompt(input);
      const body = {
        model: NOTES_MODEL,
        messages: [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
        response_format: { type: "json_object" },
        reasoning_effort: "none",
        max_completion_tokens: MAX_REPLY_TOKENS,
      };
      // A token is at least one byte, so the prompt's bytes, plus room for the chat template,
      // bound its tokens. Every prompt token is priced at the full input rate.
      const promptBytes = Buffer.byteLength(prompt.system) + Buffer.byteLength(prompt.user);
      const maxCostUsd = deepseekCostUsd({ prompt_tokens: promptBytes + 256, completion_tokens: MAX_REPLY_TOKENS });
      await paidCall(db, deps.job, { provider: "deepseek", model: NOTES_MODEL, maxCostUsd }, async () => {
        record.attempts.push(attempt);
        await saveRecord(rawDir, record);
        for (let retry = 0; ; retry++) {
          await waitTurn();
          const response = await deps.fetch(HIVE_URL, {
            method: "POST",
            headers: { authorization: `Bearer ${deps.apiKey}`, "content-type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
          const text = await response.text();
          if (response.status === 429 && retry < MAX_RATE_LIMIT_RETRIES) {
            const seconds = Number(response.headers.get("retry-after"));
            await sleep(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 2 ** retry * 1000);
            continue;
          }
          if (response.status === 405) throw new OutOfCreditError("HTTP 405: the Hive account is out of credit; add Organization Credit, then run again");
          if (response.status === 401 || response.status === 403) throw new OutOfCreditError(`HTTP ${response.status}: the key was rejected; check DEEPSEEK_API_KEY`);
          const usage = HiveUsage.safeParse(safeJson(text));
          // Without a usage report the call is counted at its maximum.
          const costUsd = usage.success ? deepseekCostUsd(usage.data.usage) : maxCostUsd;
          attempt.reply = { status: response.status, body: text, costUsd };
          await saveRecord(rawDir, record);
          return { value: undefined, costUsd };
        }
      });
    };

    let stopped: unknown = null;
    const handle = async (personId: number) => {
      const input = notesInput(firm, personId);
      const inputHash = createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 16);
      const record = (await readRecord(rawDir, personId)) ?? { personId, attempts: [] };
      const good = record.attempts.findLast((attempt) => attempt.problems?.length === 0);
      if (good && good.inputHash !== inputHash && !options.rewrite) {
        report.stale.push(personId);
        return;
      }
      if (good && good.inputHash === inputHash && (!options.rewrite || good.promptVersion === PROMPT_VERSION)) {
        const notes = readReply(good, input);
        if (!notes.ok) throw new Error(`Person ${personId}'s saved reply no longer reads as notes: ${notes.problems.join("; ")}`);
        const bodies = noteChunks(firm, personId, notes.notes).map((row) => row.body);
        if (JSON.stringify(bodies) === JSON.stringify(stored.get(personId) ?? [])) {
          report.unchanged++;
        } else {
          await saveNotes(db, firm, personId, notes.notes);
          report.rebuilt.push(personId);
        }
        return;
      }

      const current = (attempt: Attempt) => attempt.promptVersion === PROMPT_VERSION && attempt.inputHash === inputHash;
      while (record.attempts.filter(current).length < MAX_ATTEMPTS) {
        if (stopped) return;
        const attempt: Attempt = { startedAt: new Date().toISOString(), promptVersion: PROMPT_VERSION, inputHash };
        try {
          await ask(input, record, attempt);
        } catch (error) {
          // Stopping errors, and failures before the call was made (the ledger or the disk), stop
          // the job. A failed call is kept as a possibly billed attempt and tried again.
          if (error instanceof OutOfCreditError || error instanceof BudgetExceededError || !record.attempts.includes(attempt)) throw error;
          attempt.error = error instanceof Error ? error.message : String(error);
          await saveRecord(rawDir, record);
          if (!attempt.reply) continue;
        }
        const notes = readReply(attempt, input);
        attempt.problems = notes.ok ? [] : notes.problems;
        await saveRecord(rawDir, record);
        if (notes.ok) {
          await saveNotes(db, firm, personId, notes.notes);
          report.written.push(personId);
          return;
        }
      }
      report.failed.push({ personId, problems: record.attempts.filter(current).flatMap((attempt) => attempt.problems ?? [attempt.error ?? "no reply was saved"]) });
    };

    const queue = [...options.personIds];
    let handled = 0;
    const worker = async () => {
      for (let personId = queue.shift(); personId !== undefined && !stopped; personId = queue.shift()) {
        try {
          await handle(personId);
        } catch (error) {
          stopped = error;
        }
        handled++;
        if (handled % 100 === 0) deps.job.log(`[${deps.job.name}] ${handled} of ${options.personIds.length} people handled`);
      }
    };
    await Promise.all(Array.from({ length: options.concurrency ?? 64 }, worker));
    if (stopped) throw stopped;

    for (const personId of options.personIds) {
      const record = await readRecord(rawDir, personId);
      report.lostReplies += record?.attempts.filter((attempt) => !attempt.reply).length ?? 0;
    }
    report.failed.sort((a, b) => a.personId - b.personId);
    return report;
  } finally {
    await releaseLock();
  }
}

const HiveUsage = z.object({
  usage: z.object({
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
    prompt_tokens_details: z.object({ cached_tokens: z.number() }).nullish(),
  }),
});
const HiveChoice = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }), finish_reason: z.string().nullable() })).min(1),
});
const NotesReply = z.record(z.string(), z.string());

// Reads the notes out of a saved reply, or says what is wrong with it.
export function readReply(attempt: Attempt, input: NotesInput): { ok: true; notes: WrittenNote[] } | { ok: false; problems: string[] } {
  const fail = (problem: string) => ({ ok: false as const, problems: [problem] });
  if (!attempt.reply) return fail(attempt.error ?? "no reply was saved");
  if (attempt.reply.status !== 200) return fail(`HTTP ${attempt.reply.status}: ${attempt.reply.body.slice(0, 200)}`);
  const envelope = HiveChoice.safeParse(safeJson(attempt.reply.body));
  if (!envelope.success) return fail("the response is not a chat completion");
  const choice = envelope.data.choices[0];
  if (choice?.finish_reason === "length") return fail("the reply was cut off at the token limit");
  const content = choice?.message.content?.trim() ?? "";
  if (content === "") return fail("the reply is blank");
  const parsed = safeJson(content);
  if (parsed === undefined) return fail("the reply is not valid json");
  const reply = NotesReply.safeParse(parsed);
  if (!reply.success) return fail("the reply is not notes json");
  const wanted = input.notes.map((note) => `note_${note.seq}`);
  const got = Object.keys(reply.data);
  if (got.join() !== wanted.join()) return fail(`expected ${wanted.join(", ")}, got ${got.join(", ") || "none"}`);
  const notes = input.notes.map((note) => ({ seq: note.seq, text: (reply.data[`note_${note.seq}`] ?? "").trim() }));
  const problems = notes.flatMap((note) => {
    const count = note.text.split(/\s+/).filter(Boolean).length;
    return count < MIN_WORDS || count > MAX_WORDS ? [`note ${note.seq} has ${count} words`] : [];
  });
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, notes };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const recordPath = (rawDir: string, personId: number) => join(rawDir, `${String(personId).padStart(5, "0")}.json`);

export async function readRecord(rawDir: string, personId: number): Promise<RawRecord | null> {
  try {
    return RawRecord.parse(JSON.parse(await readFile(recordPath(rawDir, personId), "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw new Error(`Cannot read the raw responses of person ${personId}`, { cause: error });
  }
}

// Written to a temporary file and renamed over the old one, so a crash never leaves half a file.
async function saveRecord(rawDir: string, record: RawRecord): Promise<void> {
  const path = recordPath(rawDir, record.personId);
  await writeFile(`${path}.tmp`, JSON.stringify(record, null, 1));
  await rename(`${path}.tmp`, path);
}

// One notes job per folder at a time, so two runs can never pay for the same person. A lock left
// by a process that has since died is taken over.
async function takeLock(rawDir: string): Promise<() => Promise<void>> {
  const path = join(rawDir, ".lock");
  for (let tries = 0; tries < 2; tries++) {
    try {
      const file = await open(path, "wx");
      await file.writeFile(String(process.pid));
      await file.close();
      return () => rm(path, { force: true });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      const pid = Number(await readFile(path, "utf8").catch(() => ""));
      if (pid === process.pid || (Number.isInteger(pid) && pid > 0 && isAlive(pid))) {
        throw new Error(`another notes job (process ${pid}) is using ${rawDir}; wait for it to finish`);
      }
      await rm(path, { force: true });
    }
  }
  throw new Error(`Cannot take the lock on ${rawDir}`);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}
