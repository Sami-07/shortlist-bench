import { mkdir } from "node:fs/promises";
import type { Kysely } from "kysely";
import { answerKey, type Brief } from "./briefs";
import { retryOnLostConnection, type Database } from "./db";
import { notePlanProblem, type Firm } from "./firm";
import { wait } from "./http";
import { notesInput, notesPrompt, PROMPT_VERSION, type NotesInput } from "./notes";
import { correction } from "./notes-correction";
import { answered, JobStopped, openHive, type Hive } from "./notes-hive";
import {
  acceptedWrite,
  notesInputHash,
  PersonRecordError,
  readRecord,
  saveRecord,
  takeLock,
  type Attempt,
  type RawRecord,
} from "./notes-record";
import { noteChunks, saveNotes, storedNoteBodies, storeInPersonOrder } from "./notes-store";
import { checkWrite, readReply, scanNotes } from "./notes-write-check";
import { jobSpentUsd, usd, type Job } from "./spend";

// Four notes of at most 150 words, in json, stay well under this.
const MAX_REPLY_TOKENS = 2000;
// Writes that got an answer, per person and prompt, whatever was wrong with them, before the
// person is reported and not tried again. A rewrite is told what was wrong, so late writes are
// still often accepted, and one more costs far less than a person left without notes (see
// docs/providers.md).
const MAX_ATTEMPTS = 10;
const PROGRESS_EVERY_MS = 30_000;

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
  const log = (line: string) => {
    const stamp = new Date(now()).toISOString().slice(0, 19).replace("T", " ");
    deps.job.log(`[${job.name}] ${stamp} ${line}`);
  };
  await mkdir(rawDir, { recursive: true });
  const releaseLock = await takeLock(rawDir);
  try {
    const problem = await retryOnLostConnection(() => notePlanProblem(db, firm, personIds), sleep);
    if (problem) throw new Error(`The firm in the database does not match the firm these notes are for: ${problem}`);
    const stored = await storedNoteBodies(db, personIds, sleep);
    const spentBefore = await retryOnLostConnection(() => jobSpentUsd(db, job.name), sleep);

    const requestsPerSecond = options.requestsPerSecond ?? 4;
    const hive = openHive({ db, job, fetch: deps.fetch, apiKey: deps.apiKey, requestsPerSecond, sleep, now, log });
    const report: NotesJobReport = {
      written: [],
      rebuilt: [],
      unchanged: 0,
      failed: [],
      stale: [],
      unansweredCalls: 0,
      reordered: false,
      stopped: null,
    };
    const run = { started: now(), handled: 0, paidPeople: 0 };
    const work: PersonWork = { db, firm, rawDir, sleep, hive, options, stored, run };

    const queue = [...personIds];
    const worker = async () => {
      for (let personId = queue.shift(); personId !== undefined && !hive.stopped; personId = queue.shift()) {
        try {
          const outcome = await notesFor(personId, work);
          if (outcome.kind === "failed") report.failed.push({ personId, problems: outcome.problems, retryable: true });
          else if (outcome.kind === "unchanged") report.unchanged++;
          else report[outcome.kind].push(personId);
          run.handled++;
        } catch (error) {
          if (error instanceof PersonRecordError) {
            report.failed.push({ personId, problems: [`skipped: ${error.message}`], retryable: false });
            run.handled++;
          } else if (!(error instanceof JobStopped)) {
            hive.stop(error instanceof Error ? error : new Error(String(error)));
          }
        }
      }
    };
    const progress = () => log(progressLine(run, personIds.length, report.failed.length, spentBefore, hive.spending, now()));
    const ticker = setInterval(progress, PROGRESS_EVERY_MS);
    try {
      await Promise.all(Array.from({ length: options.concurrency ?? 64 }, worker));
    } finally {
      clearInterval(ticker);
    }
    progress();

    report.failed.sort((a, b) => a.personId - b.personId);
    report.unansweredCalls = hive.spending.unansweredCalls;
    report.stopped = hive.stopped;
    if (!report.stopped && firm.people.every((person) => personIds.includes(person.id))) {
      report.reordered = await retryOnLostConnection(() => storeInPersonOrder(db), sleep);
    }
    return report;
  } finally {
    await releaseLock();
  }
}

// What every person's work shares.
type PersonWork = {
  db: Kysely<Database>;
  firm: Firm;
  rawDir: string;
  sleep: (ms: number) => Promise<void>;
  hive: Hive;
  options: NotesJobOptions;
  // Each person's stored note chunk bodies when the job started.
  stored: Map<number, string[]>;
  run: { paidPeople: number };
};

type PersonOutcome = { kind: "written" | "rebuilt" | "unchanged" | "stale" } | { kind: "failed"; problems: string[] };

// One person: use the notes already accepted for them, or else write, check, correct and write
// again until a write is accepted, then store the notes. Throws PersonRecordError when their
// saved record cannot be used, and JobStopped once the job has stopped.
async function notesFor(personId: number, work: PersonWork): Promise<PersonOutcome> {
  const { db, firm, sleep, options } = work;
  const input = notesInput(firm, personId);
  const inputHash = notesInputHash(input);
  const record = (await readRecord(work.rawDir, personId)) ?? { personId, attempts: [] };

  const good = acceptedWrite(record);
  if (good && good.inputHash !== inputHash && !options.rewrite) return { kind: "stale" };
  const accepted = good?.inputHash === inputHash ? readReply(good, input) : null;
  // A rewrite also writes again notes that an earlier, looser word scan accepted.
  const rescanned = accepted?.ok ? scanNotes(firm, input, accepted.notes) : [];
  const upToDate = good?.promptVersion === PROMPT_VERSION && rescanned.length === 0;
  if (accepted && (!options.rewrite || upToDate)) {
    if (!accepted.ok) throw new PersonRecordError(`the accepted reply no longer reads as notes: ${accepted.problems.join("; ")}`);
    const bodies = noteChunks(firm, personId, accepted.notes).map((row) => row.body);
    if (JSON.stringify(bodies) === JSON.stringify(work.stored.get(personId) ?? [])) return { kind: "unchanged" };
    await retryOnLostConnection(() => saveNotes(db, firm, personId, accepted.notes), sleep);
    return { kind: "rebuilt" };
  }

  work.run.paidPeople++;
  const passed = await writeUntilAccepted(record, input, inputHash, { write: good, problems: rescanned }, work);
  if (!passed) {
    const tries = record.attempts.filter((attempt) => isCurrent(attempt, inputHash));
    return { kind: "failed", problems: tries.map((attempt) => (attempt.problems ?? []).join("; ")) };
  }
  const notes = readReply(passed, input);
  if (!notes.ok) throw new PersonRecordError(`the accepted reply does not read as notes: ${notes.problems.join("; ")}`);
  await retryOnLostConnection(() => saveNotes(db, firm, personId, notes.notes), sleep);
  return { kind: "written" };
}

// Writes until a write passes every check, and returns it, or null once this round's writes are
// used up. Each write after the first is told what was wrong with the one before; the first new
// write after `accepted` notes is told what the current word scan finds in them.
async function writeUntilAccepted(
  record: RawRecord,
  input: NotesInput,
  inputHash: string,
  accepted: { write: Attempt | undefined; problems: string[] },
  work: PersonWork,
): Promise<Attempt | null> {
  const { hive, firm } = work;
  const save = () => saveRecord(work.rawDir, record);
  const check = (attempt: Attempt) => checkWrite(attempt, input, firm, hive, save);
  const current = () => record.attempts.filter((attempt) => isCurrent(attempt, inputHash));

  const tries = current();
  const latest = Math.max(1, ...tries.map(roundOf));
  const usedUp = tries.filter((attempt) => roundOf(attempt) === latest).length >= MAX_ATTEMPTS;
  const round = work.options.retryFailed && usedUp ? latest + 1 : latest;
  // The checks may have changed since the earlier rounds, so their rejected writes are checked
  // again, newest first, before a new round starts: a reading already saved is used, and one is
  // paid for only when the word scan now passes.
  if (round > latest) {
    for (const attempt of tries.reverse()) {
      if (attempt.problems?.length === 0) continue;
      const problems = await check(attempt);
      attempt.firstProblems ??= attempt.problems;
      attempt.problems = problems;
      await save();
      if (problems.length === 0) return attempt;
    }
  }

  for (;;) {
    // A write paid for but not yet checked, when an earlier run stopped, is checked first.
    let attempt = record.attempts.find((entry) => isCurrent(entry, inputHash) && entry.problems === undefined);
    if (!attempt) {
      if (current().filter((entry) => roundOf(entry) === round).length >= MAX_ATTEMPTS) return null;
      const last = current().at(-1) ?? accepted.write;
      const problems = last === accepted.write ? accepted.problems : (last?.problems ?? []);
      // The correction follows the whole first-write prompt, so a rewrite shares its cached
      // prefix, and the first-write prompt, which PROMPT_VERSION identifies, stays the same.
      const prompt = notesPrompt(input);
      attempt = await hive.call(
        record.attempts,
        (startedAt) => ({ startedAt, promptVersion: PROMPT_VERSION, inputHash, ...(round > 1 ? { round } : {}) }),
        save,
        { system: prompt.system, user: prompt.user + correction(input, problems) },
        MAX_REPLY_TOKENS,
      );
    }
    attempt.problems = await check(attempt);
    await save();
    if (attempt.problems.length === 0) return attempt;
  }
}

// A write from the current prompt and the person's current facts that Hive answered: only these
// count as tries.
const isCurrent = (attempt: Attempt, inputHash: string) =>
  attempt.promptVersion === PROMPT_VERSION && attempt.inputHash === inputHash && answered(attempt);

const roundOf = (attempt: Attempt) => attempt.round ?? 1;

function progressLine(
  run: { started: number; handled: number; paidPeople: number },
  total: number,
  failed: number,
  spentBefore: number,
  spending: Hive["spending"],
  now: number,
): string {
  const minutes = Math.max(now - run.started, 1) / 60_000;
  const left = total - run.handled;
  const pace = run.handled / minutes;
  const minutesLeft = pace > 0 ? Math.round(left / pace) : null;
  const timeLeft = minutesLeft === null ? "time left unknown" : `about ${Math.floor(minutesLeft / 60)} h ${minutesLeft % 60} min left`;
  const perPerson = run.paidPeople > 0 ? spending.spentUsd / run.paidPeople : 0;
  const spent = spentBefore + spending.spentUsd;
  const cached = spending.promptTokens > 0 ? Math.round((spending.cachedTokens / spending.promptTokens) * 100) : 0;
  return (
    `${run.handled} of ${total} people done, ${failed} failed, ${left} left; ` +
    `${pace.toFixed(1)} a minute, ${timeLeft}; ` +
    `spent ${usd(spent)}, ${usd(perPerson)} a person written, projected ${usd(spent + perPerson * left)} in all; ` +
    `${cached}% of prompt tokens cached`
  );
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
