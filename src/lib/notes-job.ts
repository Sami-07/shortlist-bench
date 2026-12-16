import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { z } from "zod";
import { answerKey, type Brief } from "./briefs";
import type { Database } from "./db";
import { notePlanProblem, type Firm } from "./firm";
import { postWithRetry, wait } from "./http";
import { notesInput, notesPrompt, PROMPT_VERSION, type NotesInput } from "./notes";
import { compareReading, EMPTY_READING, NoteReading, readingPrompt } from "./notes-reading";
import { scanNote } from "./notes-scan";
import { deepseekCostUsd } from "./prices";
import { paidCall, type Job } from "./spend";

export const NOTES_MODEL = "deepseek-ai/deepseek-v4.1-flash-1214";
export const HIVE_URL = "https://api-cdn.thehive.ai/api/v3/chat/completions";
// Four notes of at most 150 words, in json, stay well under this.
const MAX_REPLY_TOKENS = 2000;
// Four readings in json stay well under this.
export const MAX_READING_TOKENS = 4000;
// The reading is a check, so it should give the same answer every time; the writing keeps the
// model's default temperature for varied notes.
export const READING_TEMPERATURE = 0;
const REQUEST_TIMEOUT_MS = 120_000;
// Writes tried per person and prompt, whatever was wrong with them, before the person is
// reported and not tried again.
const MAX_ATTEMPTS = 4;
// Readings tried per write when a reading's reply cannot be used.
const MAX_READINGS = 2;
const MAX_RATE_LIMIT_RETRIES = 6;
const MIN_WORDS = 40;
const MAX_WORDS = 150;
const INSERT_BATCH = 1000;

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
  // People never accepted, and people skipped because their saved record cannot be used.
  failed: { personId: number; problems: string[] }[];
  // People whose stored notes were written from other facts: their plan changed since.
  stale: number[];
  // Calls whose reply never arrived or was never saved. Each may have been billed.
  lostReplies: number;
  // Whether the note chunks were stored again in person order, after a run over everyone.
  reordered: boolean;
};

// One paid call. Written to disk before the call is made and again when its reply arrives, so a
// crash in between leaves a record of a call that may have been billed.
const HiveCall = z.object({
  startedAt: z.string(),
  reply: z.object({ status: z.number(), body: z.string(), costUsd: z.number() }).optional(),
  error: z.string().optional(),
});
type HiveCall = z.infer<typeof HiveCall>;
// One write of a person's notes, and the blind readings of it.
const Attempt = HiveCall.extend({
  promptVersion: z.string(),
  inputHash: z.string(),
  readings: z.array(HiveCall).optional(),
  // What was wrong with the notes; empty once they are accepted, unset until they are checked.
  problems: z.array(z.string()).optional(),
});
export type Attempt = z.infer<typeof Attempt>;
const RawRecord = z.object({ personId: z.number(), attempts: z.array(Attempt) });
export type RawRecord = z.infer<typeof RawRecord>;

// Hive refused the account: out of credit, or the key was rejected. No later call can succeed.
export class HiveRefusedError extends Error {
  override name = "HiveRefusedError";
}

// One person's saved record cannot be used. The job skips them and reports it.
export class PersonRecordError extends Error {
  override name = "PersonRecordError";
}

// The request was sent and no reply came back, so it may have been billed.
class NoReplyError extends Error {}

export type WrittenNote = { seq: number; text: string };

// Writes notes for each person, resumable at any point:
// - One call writes all of a person's notes. The word scan then looks for planned companies,
//   years, pay and cities, and a second call, which sees the notes but not their plan, reads
//   their facts back; code compares that reading with the plan. Notes are accepted only when
//   both find nothing, and written again otherwise, up to four times per person and prompt.
// - A person counts as done once accepted notes are saved on disk. A rerun never calls for them
//   again, and only rewrites their note chunks if the database lost them. A write whose
//   reading was never made is read on the next run, without writing again.
// - Blank, malformed, cut-off or wrong-length replies count as bad writes. Nothing is accepted
//   quietly: a person who runs out of tries is reported, with what was wrong each time.
// - A problem with one person's saved record skips that person. A problem with the whole run
//   (Hive refusing the account, the budget, the disk or the ledger) stops it.
export async function runNotesJob(deps: NotesJobDeps, options: NotesJobOptions): Promise<NotesJobReport> {
  const { db, firm, rawDir } = deps;
  const personIds = [...new Set(options.personIds)];
  const sleep = deps.sleep ?? wait;
  const companies = firm.visible.companies.map((company) => company.name);
  await mkdir(rawDir, { recursive: true });
  const releaseLock = await takeLock(rawDir);
  try {
    const problem = await notePlanProblem(db, firm, personIds);
    if (problem) throw new Error(`The firm in the database does not match the firm these notes are for: ${problem}`);

    const stored = new Map<number, string[]>();
    for (let i = 0; i < personIds.length; i += INSERT_BATCH) {
      const rows = await db
        .selectFrom("visible.chunk")
        .select(["person_id", "body"])
        .where("kind", "=", "note")
        .where("person_id", "in", personIds.slice(i, i + INSERT_BATCH))
        .orderBy("person_id")
        .orderBy("note_seq")
        .execute();
      for (const row of rows) stored.set(row.person_id, [...(stored.get(row.person_id) ?? []), row.body]);
    }

    const report: NotesJobReport = { written: [], rebuilt: [], unchanged: 0, failed: [], stale: [], lostReplies: 0, reordered: false };
    const interval = 1000 / (options.requestsPerSecond ?? 4);
    let nextStart = 0;
    const waitTurn = async () => {
      const now = Date.now();
      const at = Math.max(now, nextStart);
      nextStart = at + interval;
      if (at > now) await sleep(at - now);
    };

    // Makes one paid call into `entry`, saved in `list` on disk before it is sent. A request that
    // gets no reply is kept as a possibly billed call with its error. Anything else that goes
    // wrong stops the job: a refused account, the budget, and failing to save to disk or to the
    // ledger. A reply is saved before the ledger is settled, so a paid reply is never lost.
    const call = async <T extends HiveCall>(record: RawRecord, list: T[], entry: T, prompt: { system: string; user: string }, maxTokens: number, temperature?: number) => {
      const { body, maxCostUsd } = hiveRequest(prompt, maxTokens, temperature);
      try {
        const notSent = await paidCall(db, deps.job, { provider: "deepseek", model: NOTES_MODEL, maxCostUsd }, async () => {
          list.push(entry);
          try {
            await saveRecord(rawDir, record);
          } catch (error) {
            list.splice(list.indexOf(entry), 1);
            return { value: error, costUsd: 0 };
          }
          let reply: { status: number; text: string };
          try {
            reply = await postWithRetry(deps.fetch, HIVE_URL, { authorization: `Bearer ${deps.apiKey}` }, body, {
              retries: MAX_RATE_LIMIT_RETRIES,
              retryOn: (status) => status === 429,
              timeoutMs: REQUEST_TIMEOUT_MS,
              sleep,
              beforeEach: waitTurn,
            });
          } catch (error) {
            entry.error = error instanceof Error ? error.message : String(error);
            await saveRecord(rawDir, record);
            throw new NoReplyError(entry.error);
          }
          const refused =
            reply.status === 405
              ? "HTTP 405: the Hive account is out of credit; add Organization Credit, then run again"
              : reply.status === 401 || reply.status === 403
                ? `HTTP ${reply.status}: Hive rejected the key; check DEEPSEEK_API_KEY`
                : null;
          if (refused) {
            entry.error = refused;
            await saveRecord(rawDir, record);
            throw new HiveRefusedError(refused);
          }
          const usage = HiveUsage.safeParse(safeJson(reply.text));
          // Without a usage report the call is counted at its maximum.
          const costUsd = usage.success ? deepseekCostUsd(usage.data.usage) : maxCostUsd;
          entry.reply = { status: reply.status, body: reply.text, costUsd };
          await saveRecord(rawDir, record);
          return { value: null, costUsd };
        });
        if (notSent !== null) throw new Error(`No call was made: ${notSent instanceof Error ? notSent.message : String(notSent)}`, { cause: notSent });
      } catch (error) {
        if (!(error instanceof NoReplyError)) throw error;
      }
    };

    // What is wrong with a write's notes, reading them back if the word scan finds nothing.
    const check = async (input: NotesInput, record: RawRecord, attempt: Attempt): Promise<string[]> => {
      const written = readReply(attempt, input);
      if (!written.ok) return written.problems;
      const inNote = (seq: number, finding: { problem: string; kind: string; detail: string }) => `note ${seq}: ${finding.problem} ${finding.kind}: ${finding.detail}`;
      const scanned = input.notes.flatMap((note) => scanNote(written.notes.find((entry) => entry.seq === note.seq)?.text ?? "", note, input.pronoun, companies).map((finding) => inNote(note.seq, finding)));
      if (scanned.length > 0) return scanned;

      const readings = (attempt.readings ??= []);
      const toRead = input.notes.map((note) => ({ ...note, text: written.notes.find((entry) => entry.seq === note.seq)?.text ?? "" }));
      for (;;) {
        const reads = readings.map((reading) => readReading(reading, input));
        for (const read of reads) {
          if (read.ok) return input.notes.flatMap((note) => compareReading(read.readings.get(note.seq) ?? EMPTY_READING, note).map((finding) => inNote(note.seq, finding)));
        }
        if (readings.length >= MAX_READINGS) return ["the blind check gave no usable reading", ...reads.flatMap((read) => (read.ok ? [] : read.problems))];
        await call(record, readings, { startedAt: new Date().toISOString() }, readingPrompt(input.name, toRead), MAX_READING_TOKENS, READING_TEMPERATURE);
      }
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
        if (!notes.ok) throw new PersonRecordError(`the accepted reply no longer reads as notes: ${notes.problems.join("; ")}`);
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
      for (;;) {
        if (stopped) return;
        // A write paid for but not yet checked, when an earlier run stopped, is checked first.
        let attempt = record.attempts.find((entry) => current(entry) && entry.reply !== undefined && entry.problems === undefined);
        if (!attempt) {
          if (record.attempts.filter(current).length >= MAX_ATTEMPTS) break;
          attempt = { startedAt: new Date().toISOString(), promptVersion: PROMPT_VERSION, inputHash };
          await call(record, record.attempts, attempt, notesPrompt(input), MAX_REPLY_TOKENS);
          if (!attempt.reply) continue;
        }
        attempt.problems = await check(input, record, attempt);
        await saveRecord(rawDir, record);
        if (attempt.problems.length === 0) {
          const notes = readReply(attempt, input);
          if (!notes.ok) throw new PersonRecordError(`the accepted reply does not read as notes: ${notes.problems.join("; ")}`);
          await saveNotes(db, firm, personId, notes.notes);
          report.written.push(personId);
          return;
        }
      }
      report.failed.push({ personId, problems: record.attempts.filter(current).map((attempt) => (attempt.problems ?? [attempt.error ?? "no reply was saved"]).join("; ")) });
    };

    const queue = [...personIds];
    let handled = 0;
    const worker = async () => {
      for (let personId = queue.shift(); personId !== undefined && !stopped; personId = queue.shift()) {
        try {
          await handle(personId);
        } catch (error) {
          if (error instanceof PersonRecordError) report.failed.push({ personId, problems: [`skipped: ${error.message}`] });
          else stopped = error;
        }
        handled++;
        if (handled % 100 === 0) deps.job.log(`[${deps.job.name}] ${handled} of ${personIds.length} people handled`);
      }
    };
    await Promise.all(Array.from({ length: options.concurrency ?? 64 }, worker));
    if (stopped) throw stopped;

    for (const personId of personIds) {
      const record = await readRecord(rawDir, personId).catch((error: unknown) => {
        if (error instanceof PersonRecordError) return null;
        throw error;
      });
      const calls = record?.attempts.flatMap((attempt) => [attempt, ...(attempt.readings ?? [])]) ?? [];
      report.lostReplies += calls.filter((entry) => !entry.reply).length;
    }
    report.failed.sort((a, b) => a.personId - b.personId);
    if (firm.people.every((person) => personIds.includes(person.id))) report.reordered = await storeInPersonOrder(db);
    return report;
  } finally {
    await releaseLock();
  }
}

// A person's note chunks. Each note is stored once, as its chunk: a context line (person, current
// title, kind, date) and then the note, so a note that only says "she" still matches searches
// for the person.
export function noteChunks(firm: Firm, personId: number, notes: WrittenNote[]) {
  const person = firm.visible.people[personId - 1];
  const plan = firm.notePlans[personId - 1];
  if (!person || !plan) throw new Error(`Person ${personId} is not in the firm`);
  const title = person.workHistory.at(-1)?.title ?? "";
  return notes.map((note) => {
    const planned = plan.find((entry) => entry.seq === note.seq);
    if (!planned) throw new Error(`Person ${personId} has no planned note ${note.seq}`);
    const kind = planned.kind === "call" ? "call summary" : "note";
    return {
      person_id: personId,
      kind: "note" as const,
      note_seq: note.seq,
      body: `${person.name} · ${title} · ${kind} · ${planned.writtenOn}\n${note.text}`,
    };
  });
}

// Replaces a person's note chunks with these notes, and touches no one else's.
export async function saveNotes(db: Kysely<Database>, firm: Firm, personId: number, notes: WrittenNote[]): Promise<void> {
  const rows = noteChunks(firm, personId, notes);
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom("visible.chunk").where("person_id", "=", personId).where("kind", "=", "note").execute();
    if (rows.length > 0) await trx.insertInto("visible.chunk").values(rows).execute();
  });
}

// Notes are written for the sample first and then for everyone else, so the order of chunk ids
// would show who was in the sample. Once a run has covered everyone, the note chunks are stored
// again, unchanged, in person order. Returns whether anything moved.
async function storeInPersonOrder(db: Kysely<Database>): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const rows = await trx.selectFrom("visible.chunk").select(["person_id", "note_seq", "body"]).where("kind", "=", "note").orderBy("id").execute();
    const position = (row: (typeof rows)[number]) => row.person_id * 100 + (row.note_seq ?? 0);
    if (rows.every((row, i) => i === 0 || position(rows[i - 1] ?? row) < position(row))) return false;
    rows.sort((a, b) => position(a) - position(b));
    await trx.deleteFrom("visible.chunk").where("kind", "=", "note").execute();
    for (let i = 0; i < rows.length; i += INSERT_BATCH) {
      await trx
        .insertInto("visible.chunk")
        .values(rows.slice(i, i + INSERT_BATCH).map((row) => ({ ...row, kind: "note" as const })))
        .execute();
    }
    return true;
  });
}

// A chat completion request to the notes model with thinking off and json mode on, and the most
// it can cost: a token is at least one byte, so the prompt's bytes, plus room for the chat
// template, bound its tokens, each priced at the full input rate.
export function hiveRequest(prompt: { system: string; user: string }, maxTokens: number, temperature?: number): { body: string; maxCostUsd: number } {
  const body = JSON.stringify({
    model: NOTES_MODEL,
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    response_format: { type: "json_object" },
    reasoning_effort: "none",
    max_completion_tokens: maxTokens,
    ...(temperature === undefined ? {} : { temperature }),
  });
  const promptBytes = Buffer.byteLength(prompt.system) + Buffer.byteLength(prompt.user);
  return { body, maxCostUsd: deepseekCostUsd({ prompt_tokens: promptBytes + 256, completion_tokens: maxTokens }) };
}

const SAMPLE_SIZE = 200;
const SAMPLE_MATCHES = 6;
const SAMPLE_NEAR_MISSES = 4;

// The people whose notes are written first and read by the owner. People 1 to 200 hold almost no
// matches for the dev briefs, so the sample takes, for each dev brief in order, the 6 lowest-id
// people in its answer key and its 4 lowest-id planted near-misses, each breaking a different
// condition where it can, then the lowest unused ids up to 200. It needs the full firm, whose
// plants are known only in memory. Until notes are written for everyone, the people who have
// them are this sample, so the database shows who was chosen; the full run's last step stores
// all note chunks in person order, so their ids do not show it afterwards.
export function notesSample(firm: Firm, briefs: Brief[]): number[] {
  const chosen = new Set<number>();
  for (const brief of briefs.filter((entry) => entry.set === "dev")) {
    for (const id of answerKey(brief.rule, firm).filter((id) => !chosen.has(id)).slice(0, SAMPLE_MATCHES)) chosen.add(id);
    const nearMisses = firm.plants
      .filter((plant) => plant.briefId === brief.id && plant.broken !== null && !chosen.has(plant.personId))
      .sort((a, b) => a.personId - b.personId);
    const firstOfEach = nearMisses.filter((plant, i) => nearMisses.findIndex((other) => other.broken === plant.broken) === i);
    const rest = nearMisses.filter((plant) => !firstOfEach.includes(plant));
    for (const plant of [...firstOfEach, ...rest].slice(0, SAMPLE_NEAR_MISSES)) chosen.add(plant.personId);
  }
  for (let id = 1; chosen.size < SAMPLE_SIZE && id <= firm.people.length; id++) chosen.add(id);
  return [...chosen];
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
const ReadingsReply = z.record(z.string(), z.unknown());

// The json object a call replied with, or what is wrong with the reply. Response bodies stay on
// disk and out of messages.
function replyObject(call: HiveCall): { ok: true; value: unknown } | { ok: false; problems: string[] } {
  const fail = (problem: string) => ({ ok: false as const, problems: [problem] });
  if (!call.reply) return fail(call.error ?? "no reply was saved");
  if (call.reply.status !== 200) return fail(`HTTP ${call.reply.status}`);
  const envelope = HiveChoice.safeParse(safeJson(call.reply.body));
  if (!envelope.success) return fail("the response is not a chat completion");
  const choice = envelope.data.choices[0];
  if (choice?.finish_reason === "length") return fail("the reply was cut off at the token limit");
  const content = choice?.message.content?.trim() ?? "";
  if (content === "") return fail("the reply is blank");
  const value = safeJson(content);
  if (value === undefined) return fail("the reply is not valid json");
  return { ok: true, value };
}

// Reads the notes out of a saved reply, or says what is wrong with it.
export function readReply(attempt: Attempt, input: NotesInput): { ok: true; notes: WrittenNote[] } | { ok: false; problems: string[] } {
  const object = replyObject(attempt);
  if (!object.ok) return object;
  const reply = NotesReply.safeParse(object.value);
  if (!reply.success) return { ok: false, problems: ["the reply is not notes json"] };
  const wanted = input.notes.map((note) => `note_${note.seq}`);
  // An extra key is ignored: each note is read from its own key.
  const got = Object.keys(reply.data);
  if (!wanted.every((key) => got.includes(key))) return { ok: false, problems: [`expected ${wanted.join(", ")}, got ${got.join(", ") || "none"}`] };
  const notes = input.notes.map((note) => ({ seq: note.seq, text: (reply.data[`note_${note.seq}`] ?? "").trim() }));
  const problems = notes.flatMap((note) => {
    const count = note.text.split(/\s+/).filter(Boolean).length;
    return count < MIN_WORDS || count > MAX_WORDS ? [`note ${note.seq} has ${count} words`] : [];
  });
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, notes };
}

// Reads the blind check's reading of each note out of a saved reply.
export function readReading(call: HiveCall, input: { notes: { seq: number }[] }): { ok: true; readings: Map<number, NoteReading> } | { ok: false; problems: string[] } {
  const object = replyObject(call);
  if (!object.ok) return object;
  const reply = ReadingsReply.safeParse(object.value);
  if (!reply.success) return { ok: false, problems: ["the reading is not a json object"] };
  const readings = new Map<number, NoteReading>();
  for (const note of input.notes) {
    const reading = NoteReading.safeParse(reply.data[`note_${note.seq}`]);
    if (!reading.success) return { ok: false, problems: [`the reading of note ${note.seq} is not a reading: ${reading.error.issues[0]?.message ?? ""}`] };
    readings.set(note.seq, reading.data);
  }
  return { ok: true, readings };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const recordPath = (rawDir: string, personId: number) => join(rawDir, `${String(personId).padStart(5, "0")}.json`);

// A missing record is null, a damaged one is that person's problem, and a disk that cannot be
// read stops the caller.
export async function readRecord(rawDir: string, personId: number): Promise<RawRecord | null> {
  let text: string;
  try {
    text = await readFile(recordPath(rawDir, personId), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw new Error(`Cannot read the raw responses of person ${personId} from ${rawDir}`, { cause: error });
  }
  const record = RawRecord.safeParse(safeJson(text));
  if (!record.success) throw new PersonRecordError(`the raw responses of person ${personId} are damaged`);
  return record.data;
}

// Written to a temporary file and renamed over the old one, so a crash never leaves half a file.
async function saveRecord(rawDir: string, record: RawRecord): Promise<void> {
  const path = recordPath(rawDir, record.personId);
  try {
    await writeFile(`${path}.tmp`, JSON.stringify(record, null, 1));
    // On Windows a virus scanner or indexer briefly holding the file makes a rename fail with
    // EPERM, EACCES or EBUSY; it succeeds once they let go.
    for (let tries = 1; ; tries++) {
      try {
        await rename(`${path}.tmp`, path);
        break;
      } catch (error) {
        const busy = error instanceof Error && "code" in error && ["EPERM", "EACCES", "EBUSY"].includes(String(error.code));
        if (!busy || tries === 10) throw error;
        await wait(tries * 100);
      }
    }
  } catch (error) {
    throw new Error(`Cannot save the raw responses of person ${record.personId} to ${path}; the job stops so no paid reply is lost`, { cause: error });
  }
}

// One notes job per folder at a time, so two runs can never pay for the same person. The lock
// file is written in full under a name of its own and then hard-linked into place, which fails if
// a lock exists, so no process ever sees half a lock. A lock whose process has died is removed
// under a second lock, so two processes cannot both remove it and both go on.
async function takeLock(rawDir: string): Promise<() => Promise<void>> {
  const path = join(rawDir, ".lock");
  const takeover = join(rawDir, ".lock-takeover");
  const mine = join(rawDir, `.lock-${process.pid}-${randomUUID()}`);
  await writeFile(mine, String(process.pid));
  try {
    for (let tries = 0; tries < 3; tries++) {
      if (await linkIfFree(mine, path)) return () => rm(path, { force: true });
      const holder = await lockHolder(path);
      if (holder === null) continue;
      if (holder === process.pid || isAlive(holder)) throw new Error(`another notes job (process ${holder}) is using ${rawDir}; wait for it to finish`);
      if (!(await linkIfFree(mine, takeover))) {
        throw new Error(`another notes job is taking over the lock on ${rawDir}; if none is running, delete ${takeover}`);
      }
      try {
        if ((await lockHolder(path)) === holder) await rm(path, { force: true });
      } finally {
        await rm(takeover, { force: true });
      }
    }
    throw new Error(`Cannot take the lock on ${rawDir}`);
  } finally {
    await rm(mine, { force: true });
  }
}

async function linkIfFree(from: string, to: string): Promise<boolean> {
  try {
    await link(from, to);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
}

// The process id in a lock file, or null when the lock has just been released.
async function lockHolder(path: string): Promise<number | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const pid = Number(text);
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`The lock ${path} does not hold a process id; if no notes job is running, delete it`);
  return pid;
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
