import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { link, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { wait } from "./http";
import type { NotesInput } from "./notes";
import { HiveCall } from "./notes-hive";

// The raw folder, `.notes/seed-<seed>/`, keeps one file per person with every write and reading
// paid for them, out of git and out of the database, so no paid reply is ever lost. A lock file
// lets only one notes job use the folder at a time.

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

// Identifies the facts a person's notes were written from.
export const notesInputHash = (input: NotesInput) =>
  createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 16);

// The write whose notes were accepted, if any.
export const acceptedWrite = (record: RawRecord) => record.attempts.findLast((attempt) => attempt.problems?.length === 0);

// One person's saved record cannot be used. The job skips them and reports it.
export class PersonRecordError extends Error {
  override name = "PersonRecordError";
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
export async function saveRecord(rawDir: string, record: RawRecord): Promise<void> {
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
    throw new Error(
      `Cannot save the raw responses of person ${record.personId} to ${path}; the job stops so no paid reply is lost`,
      { cause: error },
    );
  }
}

// One notes job per folder at a time, so two runs can never pay for the same person. The lock
// file names the process holding it and when that process started, since Windows soon gives a
// dead process's id to a new one. It is written in full under a name of its own and then
// hard-linked into place, which fails if a lock exists, so no process ever sees half a lock. A lock
// whose process has ended is removed under a second lock, so two processes cannot both remove it
// and both go on. Returns what releases the lock.
export async function takeLock(rawDir: string): Promise<() => Promise<void>> {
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
      const alive =
        started !== "ended" &&
        (holder.startedAt === null || started === "unknown" || Math.abs(started - holder.startedAt) < SAME_START_MS);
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
  const startTime = `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`;
  try {
    const { stdout } =
      process.platform === "win32"
        ? await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", startTime], { timeout: 30_000 })
        : await execFileAsync("ps", ["-o", "lstart=", "-p", String(pid)], { timeout: 30_000 });
    const started = Date.parse(stdout.trim());
    return Number.isFinite(started) ? started : "unknown";
  } catch {
    // The process may have ended between the two checks, or its start time is not ours to read.
    return "unknown";
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
