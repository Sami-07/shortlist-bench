import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Kysely } from "kysely";
import { z } from "zod";
import { answerKey, type Brief } from "./briefs";
import { retryOnLostConnection, type Database } from "./db";
import { notePlanProblem, type Firm } from "./firm";
import { wait } from "./http";
import { notesInput, notesPrompt, OPEN_WITH_NAME, PROMPT_VERSION, seatOn, type FactDetail, type NotesInput } from "./notes";
import { compareReading, EMPTY_READING, NoteReading, readingPrompt } from "./notes-reading";
import { scanNote } from "./notes-scan";
import { deepseekCostUsd } from "./prices";
import { jobSpentUsd, paidCall, usd, type Job } from "./spend";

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
// Timers may stand still while a laptop sleeps, so each request also checks the wall clock this
// often, and one that was in flight when the laptop slept times out soon after it wakes.
const WATCH_EVERY_MS = 1_000;
// Writes that got an answer, per person and prompt, whatever was wrong with them, before the
// person is reported and not tried again. A rewrite is told what was wrong, so late writes are
// still often accepted, and one more costs far less than a person left without notes (see
// docs/providers.md).
const MAX_ATTEMPTS = 10;
// Readings that got an answer, per write, when a reading's reply cannot be used.
const MAX_READINGS = 2;
// While Hive does not answer, the whole job waits, then sends a single call, doubling the wait
// after each one that fails up to a minute. It stops once it has waited this long in one outage.
const FIRST_PAUSE_MS = 2_000;
const MAX_PAUSE_MS = 60_000;
const MAX_OUTAGE_MS = 30 * 60_000;
const PROGRESS_EVERY_MS = 30_000;
const MIN_WORDS = 40;
const MAX_WORDS = 150;
const INSERT_BATCH = 1000;

// Statuses that mean Hive did not handle the call: a timeout, the rate limit, or a fault on its
// side. They are not attempts; Hive does not say whether it bills them, so each stays counted at
// its reserved maximum.
const unanswered = (status: number) => status === 408 || status === 429 || status >= 500;

export type NotesJobDeps = {
  db: Kysely<Database>;
  firm: Firm;
  fetch: typeof globalThis.fetch;
  apiKey: string;
  // Raw responses for this firm's seed. Kept out of git and out of the database.
  rawDir: string;
  job: Job;
  sleep?: (ms: number) => Promise<void>;
  // The wall clock, in milliseconds.
  now?: () => number;
};

export type NotesJobOptions = {
  personIds: number[];
  // Write again the people whose notes came from an older prompt.
  rewrite: boolean;
  // Give people who used up their writes without being accepted one more round of them, after
  // checking their saved writes again with the current checks.
  retryFailed?: boolean;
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
  // People never accepted, and people skipped because their saved record cannot be used;
  // retryable when they used up their latest round, so retryFailed can give them another.
  failed: { personId: number; problems: string[]; retryable: boolean }[];
  // People whose stored notes were written from other facts: their plan changed since.
  stale: number[];
  // Calls that got no reply, or a 408, 429 or 5xx. Each may have been billed and stays counted
  // at its reserved maximum.
  unansweredCalls: number;
  // Whether the note chunks were stored again in person order, after a run over everyone.
  reordered: boolean;
  // What stopped the job before it went through everyone: the first cause, or null.
  stopped: Error | null;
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
  // What the first check found, kept when retryFailed checks the write again.
  firstProblems: z.array(z.string()).optional(),
  // Unset for the first round of writes, then 2, 3 and so on for each round retryFailed gives.
  round: z.number().int().min(2).optional(),
});
export type Attempt = z.infer<typeof Attempt>;
const RawRecord = z.object({ personId: z.number(), attempts: z.array(Attempt) });
export type RawRecord = z.infer<typeof RawRecord>;

// A call Hive answered, as opposed to one it never handled. Only these count as tries.
export const answered = (call: HiveCall) => call.reply !== undefined && !unanswered(call.reply.status);

// Identifies the facts a person's notes were written from.
export const notesInputHash = (input: NotesInput) => createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 16);

// The write whose notes were accepted, if any.
export const acceptedWrite = (record: RawRecord) => record.attempts.findLast((attempt) => attempt.problems?.length === 0);

// Hive refused the account: out of credit, or the key was rejected. No later call can succeed.
export class HiveRefusedError extends Error {
  override name = "HiveRefusedError";
}

// Hive did not answer for the whole of the longest outage the job waits through.
export class HiveUnavailableError extends Error {
  override name = "HiveUnavailableError";
}

// One person's saved record cannot be used. The job skips them and reports it.
export class PersonRecordError extends Error {
  override name = "PersonRecordError";
}

// The request was sent and no reply came back, so it may have been billed.
class NoReplyError extends Error {}

// Unwinds a person's work once the job has stopped; the cause is kept in the report.
class JobStopped extends Error {}

export type WrittenNote = { seq: number; text: string };

// Writes notes for each person, resumable at any point:
// - One call writes all of a person's notes. The word scan then looks for planned companies,
//   years, pay and cities, and a second call, which sees the notes but not their plan, reads
//   their facts back; code compares that reading with the plan. Notes are accepted only when
//   both find nothing, and written again otherwise, up to ten times per person and prompt.
// - A person counts as done once accepted notes are saved on disk. A rerun never calls for them
//   again, and only rewrites their note chunks if the database lost them. A write whose
//   reading was never made is read on the next run, without writing again.
// - Blank, malformed, cut-off or wrong-length replies count as bad writes. Nothing is accepted
//   quietly: a person who runs out of tries is reported, with what was wrong each time.
// - A call Hive does not answer (no reply, a timeout, 429 or 5xx) uses no one's tries. The whole
//   job pauses and tries single calls, further apart each time, until Hive answers again, and
//   stops after 30 minutes of waiting.
// - The job's database steps are tried again over a dropped connection.
// - A problem with one person's saved record skips that person. A problem with the whole run
//   (Hive refusing the account, a long outage, the budget, the disk or the ledger) stops it: no
//   new call starts, the calls in flight finish, and the report says what stopped it.
export async function runNotesJob(deps: NotesJobDeps, options: NotesJobOptions): Promise<NotesJobReport> {
  const { db, firm, rawDir } = deps;
  const personIds = [...new Set(options.personIds)];
  const sleep = deps.sleep ?? wait;
  const now = deps.now ?? Date.now;
  const job: Job = { ...deps.job, quiet: true, sleep };
  const log = (line: string) => deps.job.log(`[${job.name}] ${line}`);
  const companies = firm.visible.companies.map((company) => company.name);
  await mkdir(rawDir, { recursive: true });
  const releaseLock = await takeLock(rawDir);
  try {
    const problem = await retryOnLostConnection(() => notePlanProblem(db, firm, personIds), sleep);
    if (problem) throw new Error(`The firm in the database does not match the firm these notes are for: ${problem}`);

    const stored = new Map<number, string[]>();
    for (let i = 0; i < personIds.length; i += INSERT_BATCH) {
      const rows = await retryOnLostConnection(
        () =>
          db
            .selectFrom("visible.chunk")
            .select(["person_id", "body"])
            .where("kind", "=", "note")
            .where("person_id", "in", personIds.slice(i, i + INSERT_BATCH))
            .orderBy("person_id")
            .orderBy("note_seq")
            .execute(),
        sleep,
      );
      for (const row of rows) stored.set(row.person_id, [...(stored.get(row.person_id) ?? []), row.body]);
    }
    const spentBefore = await retryOnLostConnection(() => jobSpentUsd(db, job.name), sleep);

    const report: NotesJobReport = { written: [], rebuilt: [], unchanged: 0, failed: [], stale: [], unansweredCalls: 0, reordered: false, stopped: null };
    const stop = (error: Error) => {
      report.stopped ??= error;
    };
    const run = { started: now(), handled: 0, paidPeople: 0, spentUsd: 0, promptTokens: 0, cachedTokens: 0 };

    const interval = 1000 / (options.requestsPerSecond ?? 4);
    let nextStart = 0;
    const waitTurn = async () => {
      const at = Math.max(now(), nextStart);
      nextStart = at + interval;
      if (at > now()) await sleep(at - now());
    };

    // While Hive is not answering, one call at a time goes through, after a pause; the others
    // wait for it. An answer from any call ends the outage.
    let outage: { problem: string; nextPauseMs: number; pausedMs: number } | null = null;
    let trial: Promise<void> | null = null;
    const turn = async (): Promise<() => void> => {
      for (;;) {
        if (report.stopped) throw new JobStopped();
        if (!outage) {
          await waitTurn();
          if (!outage && !report.stopped) return () => {};
          continue;
        }
        if (trial) {
          await trial;
          continue;
        }
        let finish = () => {};
        trial = new Promise<void>((resolve) => {
          finish = () => {
            trial = null;
            resolve();
          };
        });
        try {
          if (outage.pausedMs >= MAX_OUTAGE_MS) {
            stop(
              new HiveUnavailableError(
                `Hive has not answered through ${MAX_OUTAGE_MS / 60_000} minutes of waiting (last: ${outage.problem}). ` +
                  "Nothing paid for is lost: run the same command again once Hive answers.",
              ),
            );
            throw new JobStopped();
          }
          const pause = outage.nextPauseMs;
          log(`${stamp()} Hive is not answering (${outage.problem}); calls are paused, trying one again in ${Math.round(pause / 1000)} s`);
          await sleep(pause);
          if (outage) {
            outage.pausedMs += pause;
            outage.nextPauseMs = Math.min(pause * 2, MAX_PAUSE_MS);
          }
          if (report.stopped) throw new JobStopped();
          await waitTurn();
          return finish;
        } catch (error) {
          finish();
          throw error;
        }
      }
    };
    const stamp = () => new Date(now()).toISOString().slice(0, 19).replace("T", " ");

    // POSTs one request. A request with no reply within the timeout, by the wall clock, is aborted.
    const post = async (body: string): Promise<{ status: number; text: string; retryAfterMs: number | null }> => {
      const controller = new AbortController();
      const started = now();
      const watch = setInterval(() => {
        if (now() - started >= REQUEST_TIMEOUT_MS) controller.abort(new Error(`no reply within ${REQUEST_TIMEOUT_MS / 1000} seconds`));
      }, WATCH_EVERY_MS);
      try {
        const response = await deps.fetch(HIVE_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${deps.apiKey}`, "content-type": "application/json" },
          body,
          signal: controller.signal,
        });
        const text = await response.text();
        const seconds = Number(response.headers.get("retry-after"));
        return { status: response.status, text, retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null };
      } finally {
        clearInterval(watch);
      }
    };

    // Makes one paid call into `entry`, saved in `list` on disk before it is sent. A request that
    // gets no reply is kept as a possibly billed call with its error. Anything else that goes
    // wrong stops the job: a refused account, the budget, and failing to save to disk or to the
    // ledger. A reply is saved before the ledger is settled, so a paid reply is never lost.
    type Outcome = { answered: true } | { answered: false; problem: string; retryAfterMs: number | null };
    const send = async <T extends HiveCall>(record: RawRecord, list: T[], entry: T, body: string, maxCostUsd: number): Promise<Outcome> => {
      let retryAfterMs: number | null = null;
      try {
        const notSent = await paidCall(db, job, { provider: "deepseek", model: NOTES_MODEL, maxCostUsd }, async () => {
          list.push(entry);
          try {
            await saveRecord(rawDir, record);
          } catch (error) {
            list.splice(list.indexOf(entry), 1);
            return { value: error, costUsd: 0 };
          }
          let reply: Awaited<ReturnType<typeof post>>;
          try {
            reply = await post(body);
          } catch (error) {
            entry.error = error instanceof Error ? error.message : String(error);
            await saveRecord(rawDir, record);
            throw new NoReplyError(entry.error);
          }
          retryAfterMs = reply.retryAfterMs;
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
          if (usage.success) {
            run.promptTokens += usage.data.usage.prompt_tokens;
            run.cachedTokens += usage.data.usage.prompt_tokens_details?.cached_tokens ?? 0;
          }
          entry.reply = { status: reply.status, body: reply.text, costUsd };
          await saveRecord(rawDir, record);
          return { value: null, costUsd };
        });
        if (notSent !== null) throw new Error(`No call was made: ${notSent instanceof Error ? notSent.message : String(notSent)}`, { cause: notSent });
      } catch (error) {
        if (error instanceof NoReplyError || error instanceof HiveRefusedError) run.spentUsd += maxCostUsd;
        if (!(error instanceof NoReplyError)) throw error;
        report.unansweredCalls++;
        return { answered: false, problem: error.message, retryAfterMs: null };
      }
      run.spentUsd += entry.reply?.costUsd ?? maxCostUsd;
      if (entry.reply && unanswered(entry.reply.status)) {
        report.unansweredCalls++;
        return { answered: false, problem: `HTTP ${entry.reply.status}`, retryAfterMs };
      }
      return { answered: true };
    };

    // Calls Hive until it answers, with a new entry for each try, and returns the answered one.
    const callHive = async <T extends HiveCall>(
      record: RawRecord,
      list: T[],
      newEntry: () => T,
      prompt: { system: string; user: string },
      maxTokens: number,
      temperature?: number,
    ): Promise<T> => {
      const { body, maxCostUsd } = hiveRequest(prompt, maxTokens, temperature);
      for (;;) {
        const release = await turn();
        const entry = newEntry();
        let outcome: Outcome;
        try {
          outcome = await send(record, list, entry, body, maxCostUsd);
        } finally {
          release();
        }
        if (outcome.answered) {
          if (outage) log(`${stamp()} Hive is answering again; carrying on`);
          outage = null;
          return entry;
        }
        if (!outage) {
          outage = { problem: outcome.problem, nextPauseMs: FIRST_PAUSE_MS, pausedMs: 0 };
          log(`${stamp()} Hive did not answer a call (${outcome.problem}); pausing new calls`);
        }
        outage.problem = outcome.problem;
        if (outcome.retryAfterMs !== null) outage.nextPauseMs = Math.min(Math.max(outage.nextPauseMs, outcome.retryAfterMs), MAX_PAUSE_MS);
      }
    };

    const inNote = (seq: number, finding: { problem: string; kind: string; detail: string }) => `note ${seq}: ${finding.problem} ${finding.kind}: ${finding.detail}`;
    const scan = (input: NotesInput, written: { seq: number; text: string }[]) =>
      input.notes.flatMap((note) => scanNote(written.find((entry) => entry.seq === note.seq)?.text ?? "", note, input, companies).map((finding) => inNote(note.seq, finding)));

    // What is wrong with a write's notes, reading them back if the word scan finds nothing.
    const check = async (input: NotesInput, record: RawRecord, attempt: Attempt): Promise<string[]> => {
      const written = readReply(attempt, input);
      if (!written.ok) return written.problems;
      const scanned = scan(input, written.notes);
      if (scanned.length > 0) return scanned;

      const readings = (attempt.readings ??= []);
      const toRead = input.notes.map((note) => ({ ...note, text: written.notes.find((entry) => entry.seq === note.seq)?.text ?? "" }));
      const person = firm.people[input.personId - 1];
      const alongside = (note: (typeof toRead)[number]) => {
        const seat = person && seatOn(person.seats, note.writtenOn);
        const company = seat && firm.visible.companies[seat.companyId - 1]?.name;
        return { text: note.text, heldThen: seat && company ? { company, function: seat.function, level: seat.level, startYear: seat.startYear } : null };
      };
      for (;;) {
        const reads = readings.filter(answered).map((reading) => readReading(reading, input));
        for (const read of reads) {
          if (read.ok) {
            return toRead.flatMap((note) => compareReading(read.readings.get(note.seq) ?? EMPTY_READING, note, input.name, alongside(note)).map((finding) => inNote(note.seq, finding)));
          }
        }
        if (reads.length >= MAX_READINGS) return ["the blind check gave no usable reading", ...reads.flatMap((read) => (read.ok ? [] : read.problems))];
        await callHive(record, readings, () => ({ startedAt: new Date(now()).toISOString() }), readingPrompt(input.name, toRead), MAX_READING_TOKENS, READING_TEMPERATURE);
      }
    };

    const handle = async (personId: number) => {
      const input = notesInput(firm, personId);
      const inputHash = notesInputHash(input);
      const record = (await readRecord(rawDir, personId)) ?? { personId, attempts: [] };
      const good = acceptedWrite(record);
      if (good && good.inputHash !== inputHash && !options.rewrite) {
        report.stale.push(personId);
        return;
      }
      const accepted = good?.inputHash === inputHash ? readReply(good, input) : null;
      // A rewrite also writes again notes that an earlier, looser word scan accepted.
      const rescanned = accepted?.ok ? scan(input, accepted.notes) : [];
      const upToDate = good?.promptVersion === PROMPT_VERSION && rescanned.length === 0;
      if (accepted && (!options.rewrite || upToDate)) {
        if (!accepted.ok) throw new PersonRecordError(`the accepted reply no longer reads as notes: ${accepted.problems.join("; ")}`);
        const bodies = noteChunks(firm, personId, accepted.notes).map((row) => row.body);
        if (JSON.stringify(bodies) === JSON.stringify(stored.get(personId) ?? [])) {
          report.unchanged++;
        } else {
          await retryOnLostConnection(() => saveNotes(db, firm, personId, accepted.notes), sleep);
          report.rebuilt.push(personId);
        }
        return;
      }

      run.paidPeople++;
      const current = (attempt: Attempt) => attempt.promptVersion === PROMPT_VERSION && attempt.inputHash === inputHash && answered(attempt);
      const accept = async (attempt: Attempt) => {
        const notes = readReply(attempt, input);
        if (!notes.ok) throw new PersonRecordError(`the accepted reply does not read as notes: ${notes.problems.join("; ")}`);
        await retryOnLostConnection(() => saveNotes(db, firm, personId, notes.notes), sleep);
        report.written.push(personId);
      };
      const roundOf = (attempt: Attempt) => attempt.round ?? 1;
      const tries = record.attempts.filter(current);
      const latest = Math.max(1, ...tries.map(roundOf));
      const usedUp = tries.filter((attempt) => roundOf(attempt) === latest).length >= MAX_ATTEMPTS;
      const round = options.retryFailed && usedUp ? latest + 1 : latest;
      // The checks may have changed since the earlier rounds, so their rejected writes are checked
      // again, newest first, before a new round starts: a reading already saved is used, and one is
      // paid for only when the word scan now passes.
      if (round > latest) {
        for (const attempt of tries.reverse()) {
          if (attempt.problems?.length === 0) continue;
          const written = readReply(attempt, input);
          const scanned = written.ok ? scan(input, written.notes) : written.problems;
          const problems = scanned.length > 0 ? scanned : await check(input, record, attempt);
          attempt.firstProblems ??= attempt.problems;
          attempt.problems = problems;
          await saveRecord(rawDir, record);
          if (attempt.problems.length === 0) return accept(attempt);
        }
      }
      for (;;) {
        // A write paid for but not yet checked, when an earlier run stopped, is checked first.
        let attempt = record.attempts.find((entry) => current(entry) && entry.problems === undefined);
        if (!attempt) {
          if (record.attempts.filter((entry) => current(entry) && roundOf(entry) === round).length >= MAX_ATTEMPTS) break;
          // A rewrite of accepted notes, from this prompt or an older one, is told what the current
          // word scan finds in them.
          const last = record.attempts.filter(current).at(-1) ?? good;
          // The correction follows the whole first-write prompt, so a rewrite shares its cached
          // prefix, and the first-write prompt, which PROMPT_VERSION identifies, stays the same.
          const prompt = notesPrompt(input);
          attempt = await callHive(
            record,
            record.attempts,
            () => ({ startedAt: new Date(now()).toISOString(), promptVersion: PROMPT_VERSION, inputHash, ...(round > 1 ? { round } : {}) }),
            { system: prompt.system, user: prompt.user + correction(input, last === good ? rescanned : (last?.problems ?? [])) },
            MAX_REPLY_TOKENS,
          );
        }
        attempt.problems = await check(input, record, attempt);
        await saveRecord(rawDir, record);
        if (attempt.problems.length === 0) return accept(attempt);
      }
      report.failed.push({
        personId,
        problems: record.attempts.filter(current).map((attempt) => (attempt.problems ?? []).join("; ")),
        retryable: true,
      });
    };

    const progress = () => {
      const minutes = Math.max(now() - run.started, 1) / 60_000;
      const left = personIds.length - run.handled;
      const pace = run.handled / minutes;
      const minutesLeft = pace > 0 ? Math.round(left / pace) : null;
      const perPerson = run.paidPeople > 0 ? run.spentUsd / run.paidPeople : 0;
      const spent = spentBefore + run.spentUsd;
      const cached = run.promptTokens > 0 ? Math.round((run.cachedTokens / run.promptTokens) * 100) : 0;
      log(
        `${stamp()} ${run.handled} of ${personIds.length} people done, ${report.failed.length} failed, ${left} left; ` +
          `${pace.toFixed(1)} a minute, ${minutesLeft === null ? "time left unknown" : `about ${Math.floor(minutesLeft / 60)} h ${minutesLeft % 60} min left`}; ` +
          `spent ${usd(spent)}, ${usd(perPerson)} a person written, projected ${usd(spent + perPerson * left)} in all; ` +
          `${cached}% of prompt tokens cached`,
      );
    };

    const queue = [...personIds];
    const worker = async () => {
      for (let personId = queue.shift(); personId !== undefined && !report.stopped; personId = queue.shift()) {
        try {
          await handle(personId);
          run.handled++;
        } catch (error) {
          if (error instanceof PersonRecordError) {
            report.failed.push({ personId, problems: [`skipped: ${error.message}`], retryable: false });
            run.handled++;
          } else if (!(error instanceof JobStopped)) {
            stop(error instanceof Error ? error : new Error(String(error)));
          }
        }
      }
    };
    const ticker = setInterval(progress, PROGRESS_EVERY_MS);
    try {
      await Promise.all(Array.from({ length: options.concurrency ?? 64 }, worker));
    } finally {
      clearInterval(ticker);
    }
    progress();

    report.failed.sort((a, b) => a.personId - b.personId);
    if (!report.stopped && firm.people.every((person) => personIds.includes(person.id))) {
      report.reordered = await retryOnLostConnection(() => storeInPersonOrder(db), sleep);
    }
    return report;
  } finally {
    await releaseLock();
  }
}

// The planned fact a reading's added fact of each kind may be a misreading of. A relocation is
// quoted in the note's own words, which the word scan has already checked.
const PLANNED_AS: Record<string, FactDetail["kind"]> = { job: "seat", "past search": "candidacy", "job search": "availability", "next role": "next seat", "company detail": "company", pay: "pay" };

// One line per problem, after the whole first-write prompt. A line never quotes the plain words of
// a fact meant to be put another way, so it cannot hand the writer the words it must avoid; a
// misread job or past search is told by which part read back wrong, as the rest came across.
function correction(input: NotesInput, problems: string[]): string {
  const first = input.name.split(" ")[0] ?? input.name;
  const pronouns = input.pronoun === "she" ? "she/her" : "he/him";
  const factsOf = (seq: string) => input.notes.find((note) => String(note.seq) === seq)?.facts ?? [];
  const jobsOf = (seq: string) => factsOf(seq).flatMap((fact) => (fact.kind === "seat" || fact.kind === "candidacy" ? [fact] : []));
  const readAt = (company: string, detail: string) => detail.toLowerCase().includes(` at ${company.toLowerCase()}`);
  const lines = problems.flatMap((problem) => {
    const length = problem.match(/^note (\d+) has (\d+) words$/);
    // Terse voices wrote notes with no work subject or personal topic far too short, write after
    // write. It asks for the 50 words every length line starts at, not the MIN_WORDS that rejects a
    // note, and for more of what adds no fact: more of what the person did invited new work facts.
    if (length && Number(length[2]) < MIN_WORDS) {
      return [`Note ${length[1]} had ${length[2]} words, and every note needs at least 50 whatever the voice: write it to its length line with more of the recruiter's impression of ${first} and the tone of the talk, adding no fact.`];
    }
    if (length) return [`Note ${length[1]} had ${length[2]} words: keep it to its length line.`];
    if (problem.startsWith("expected note_")) return ["The reply did not hold every note: reply with exactly the keys asked for."];
    const found = problem.match(/^note (\d+): (added|lost|missing) ([a-z ]+?): ([\s\S]*)$/);
    if (!found) return [];
    const [, seq = "", change = "", kind = "", detail = ""] = found;
    const note = `Note ${seq}`;
    if (change === "lost" && (kind === "seat" || kind === "past search")) {
      const fact = jobsOf(seq).find((fact) => (fact.kind === "seat" ? detail === `${fact.level} ${fact.function} at ${fact.company}` : detail.startsWith(`${fact.company} ${fact.year} `)));
      const misread = `note ${seq}: added ${kind === "seat" ? "job" : kind}: `;
      if (fact && problems.some((other) => other.startsWith(misread) && readAt(fact.company, other))) return [];
    }
    if (change === "missing" && kind === "company") return [`Note ${seq} did not write the company name "${detail}" exactly: write it letter for letter as given, never shortened or misspelt.`];
    if ((change === "missing" || change === "lost") && kind === "pay") {
      return [`In note ${seq}, the pay did not come across as its one figure: give exactly the figure its wording instruction names, written the way it says, with no other figure or range.`];
    }
    if (change === "missing" && kind === "revenue") {
      return [`In note ${seq}, the company's yearly sales came across as "${detail}": give exactly the amounts its wording instruction names, with no narrower range and no other figure.`];
    }
    if (change !== "added" || kind === "unclear") {
      const fact = { seat: "job", unclear: "level, function, city or job-search status" }[kind] ?? kind;
      const named = ["company", "year", "relocation"].includes(kind) ? ` (${detail})` : "";
      return [`In note ${seq}, the ${fact}${named} its facts give did not come across: convey it as its wording instruction says, so that a careful reader takes it in exactly one way.`];
    }
    // A lowercase voice kept writing the first name in lower case, most often as the note's first word.
    if (kind === "case" && detail === first.toLowerCase()) {
      const opensWithName = input.notes.find((entry) => String(entry.seq) === seq)?.opening === OPEN_WITH_NAME;
      return [`${note} wrote "${detail}" for "${first}": write "${first}" with its capital letter every time, ${opensWithName ? "as the note's first word too" : `and do not begin the note with ${first}'s name`}.`];
    }
    if (kind === "case") return [`${note} wrote "${detail}" without its capital letters: names of people and companies, and titles, keep them, even in a lowercase voice.`];
    if (kind === "pronoun" || detail === "the recruiter" || detail.startsWith("the recruiter's name")) {
      return [`${note} wrote "${detail}": ${first} is ${pronouns}, and the recruiter writes the note as I, never by name or as "the recruiter".`];
    }
    if (kind === "plain words") return [`${note} used "${detail}" for a fact it was told to put another way: follow that fact's wording instruction alone.`];
    if (kind === "unclear sentence") return [`${note} has a sentence a reader cannot follow on a first read: "${detail}". Put it another way, as clear, complete English.`];
    if (kind === "ending") return [`${note} ended on "${detail}": end it on ${first}, the work or the plans.`];
    if (kind === "seeking") {
      const instead = factsOf(seq).some((fact) => fact.kind === "next seat")
        ? `give the role ${first} wants next only as the role ${input.pronoun} wants, with no hint of a search`
        : `leave it out, as this note gives no role ${first} wants next`;
      return [`${note} wrote "${detail}", which reads as ${first} hunting for a job, and nothing in its facts says so: ${instead}.`];
    }
    if (kind === "job" || kind === "past search") {
      const planned = jobsOf(seq).find((fact) => fact.kind === PLANNED_AS[kind] && readAt(fact.company, detail));
      if (planned) {
        const at = detail.toLowerCase().indexOf(` at ${planned.company.toLowerCase()}`);
        const title = detail.slice(0, at);
        const [stage = "", ...reason] = detail.slice(at + ` at ${planned.company}, `.length).split(", ");
        const ofRole = kind === "job" ? "" : " for the role";
        const off = [
          ...(title.startsWith(`${planned.level} `) ? [] : [`a different level${ofRole}`]),
          ...(title.endsWith(` ${planned.function}`) ? [] : [`a different function${ofRole}`]),
          ...(planned.kind === "candidacy" && stage !== planned.stage ? ["a different furthest stage"] : []),
          ...(planned.kind === "candidacy" && (reason.join(", ") || null) !== planned.reason ? ["a different reason it did not end in a placement"] : []),
        ];
        const rest = planned.kind === "seat" ? "different years, or as held now when it ended or the other way round" : planned.reason === null ? "a different year, or as not placed" : "a different year";
        return [`In note ${seq}, the ${kind} at ${planned.company} read back with ${off.join(" and ") || rest}: give it as its wording instruction says, so that a careful reader takes it in exactly one way.`];
      }
    }
    if (kind === "relocation" || kind in PLANNED_AS) {
      if (factsOf(seq).some((fact) => fact.kind === PLANNED_AS[kind] && fact.say === "indirect")) {
        return [`${note} reads as giving a ${kind} other than the one its facts give: convey it as its wording instruction says, so that a careful reader takes it in exactly one way.`];
      }
      return [`${note} reads as giving ${kind} "${detail}", which is not what its facts give: leave it out or make it match them.`];
    }
    if (kind === "step up") {
      return [`${note} reads as framing a level as a step up for ${first}: "${detail}". Put a wanted role only as its wording instruction asks, never as a level ${first} has yet to reach.`];
    }
    const words = kind === "other" ? detail.replace(/^[a-z ]+: /, "") : detail;
    return [`${note} wrote "${words}", which is not among its facts or is ruled out above: leave it out or put it another way.`];
  });
  if (lines.length === 0) return "";
  return `\n\nThese notes were written once before, and a check sent them back. Write all ${input.notes.length} notes again, keeping to everything above, and this time:\n${[...new Set(lines)].map((line) => `- ${line}`).join("\n")}`;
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
export function replyObject(call: HiveCall): { ok: true; value: unknown } | { ok: false; problems: string[] } {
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
// file names the process holding it and when that process started, since Windows soon gives a
// dead process's id to a new one. It is written in full under a name of its own and then
// hard-linked into place, which fails if a lock exists, so no process ever sees half a lock. A lock
// whose process has ended is removed under a second lock, so two processes cannot both remove it
// and both go on.
async function takeLock(rawDir: string): Promise<() => Promise<void>> {
  const path = join(rawDir, ".lock");
  const takeover = join(rawDir, ".lock-takeover");
  const mine = join(rawDir, `.lock-${process.pid}-${randomUUID()}`);
  await writeFile(mine, JSON.stringify({ pid: process.pid, startedAt: new Date(PROCESS_STARTED_AT).toISOString() }));
  try {
    for (let tries = 0; tries < 3; tries++) {
      if (await linkIfFree(mine, path)) return () => rm(path, { force: true });
      const holder = await lockHolder(path);
      if (holder === null) continue;
      const started = await processStartedAt(holder.pid);
      const alive = started !== "ended" && (holder.startedAt === null || started === "unknown" || Math.abs(started - holder.startedAt) < SAME_START_MS);
      if (alive) {
        const since = holder.startedAt === null ? "" : `, started ${new Date(holder.startedAt).toISOString()}`;
        throw new Error(
          `Another notes job (process ${holder.pid}${since}) is using ${rawDir}; wait for it to finish. ` +
            `If no notes job is running, it is safe to delete the lock ${path} and run again.`,
        );
      }
      if (!(await linkIfFree(mine, takeover))) {
        throw new Error(`Another notes job is taking over the lock on ${rawDir}; if none is running, it is safe to delete ${takeover}`);
      }
      try {
        const now = await lockHolder(path);
        if (now?.pid === holder.pid && now.startedAt === holder.startedAt) await rm(path, { force: true });
      } finally {
        await rm(takeover, { force: true });
      }
    }
    throw new Error(`Cannot take the lock ${path}; if no notes job is running, it is safe to delete it`);
  } finally {
    await rm(mine, { force: true });
  }
}

// When this process started, to the millisecond or so.
const PROCESS_STARTED_AT = Date.now() - process.uptime() * 1000;
// A process's start time as the system reports it and as Node measured it differ by Node's own
// start-up; a new process given a reused id starts long after.
const SAME_START_MS = 10_000;

async function linkIfFree(from: string, to: string): Promise<boolean> {
  try {
    await link(from, to);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
}

const LockFile = z.object({ pid: z.number().int().positive(), startedAt: z.string() });

// The process in a lock file, or null when the lock has just been released. A lock from before
// start times were recorded holds only the process id.
async function lockHolder(path: string): Promise<{ pid: number; startedAt: number | null } | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  if (/^\d+$/.test(text.trim())) return { pid: Number(text.trim()), startedAt: null };
  const lock = LockFile.safeParse(safeJson(text));
  if (!lock.success || !Number.isFinite(Date.parse(lock.data.startedAt))) {
    throw new Error(`The lock ${path} does not hold a process id and start time; if no notes job is running, it is safe to delete it`);
  }
  return { pid: lock.data.pid, startedAt: Date.parse(lock.data.startedAt) };
}

const execFileAsync = promisify(execFile);

// When a running process started, "ended" if no process has that id, or "unknown" when the system
// will not say, which the caller treats as the lock's own holder.
async function processStartedAt(pid: number): Promise<number | "ended" | "unknown"> {
  if (pid === process.pid) return PROCESS_STARTED_AT;
  try {
    process.kill(pid, 0);
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    if (!(error instanceof Error && "code" in error && error.code === "EPERM")) return "ended";
  }
  try {
    const { stdout } =
      process.platform === "win32"
        ? await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`], { timeout: 30_000 })
        : await execFileAsync("ps", ["-o", "lstart=", "-p", String(pid)], { timeout: 30_000 });
    const started = Date.parse(stdout.trim());
    return Number.isFinite(started) ? started : "unknown";
  } catch {
    // The process may have ended between the two checks, or its start time is not ours to read.
    return "unknown";
  }
}
