import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Kysely } from "kysely";
import { z } from "zod";
import { checkRequest, maxCheckCostUsd, MessageReply, readCheckReply, usageCall, type CheckSettings, type PersonCheck } from "./criteria-check";
import type { Database } from "./db";
import type { Criterion } from "./funnel-criteria";
import { ANTHROPIC_VERSION, LostRequestError, sendWithRetry, wait, type RetryOptions } from "./http";
import { anthropicCostUsd } from "./prices";
import { reserveSpend, settleSpend, type Job, type ProviderCall } from "./spend";
import type { VisibleRecord } from "./visible-record";

// The criteria check through the Message Batches API, at half price, for work no one waits on.
// It sends the same request as a live check and reads the reply the same way. A batch can take up
// to a day, so its state is kept in a file: stopped and started again, the job finds its batch
// and pays nothing twice.

const BATCHES_URL = "https://api.anthropic.com/v1/messages/batches";
const POLL_MS = 30_000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_RETRIES = 6;

// One person to check; customId names them in the batch (letters, digits, - and _, up to 64).
export type BatchItem = { customId: string; query: string; criteria: Criterion[]; record: VisibleRecord };
export type BatchDeps = {
  fetch: typeof globalThis.fetch;
  apiKey: string;
  ledger: Kysely<Database>;
  job: Job;
  settings: CheckSettings;
  // Where the batch's state is kept between runs of the job, and, if given, its raw results.
  statePath: string;
  resultsPath?: string;
  sleep?: (ms: number) => Promise<void>;
};

// unanswered, saved once the batch is settled, holds the requests it did not answer: errored,
// canceled, expired or left out. Files saved before it was kept have none.
const BatchState = z.object({
  requestsHash: z.string(),
  reservationId: z.number(),
  batchId: z.string().nullable(),
  settled: z.boolean(),
  unanswered: z.array(z.string()).optional(),
});
export type BatchState = z.infer<typeof BatchState>;

const BatchStatus = z.object({
  id: z.string(),
  processing_status: z.enum(["in_progress", "canceling", "ended"]),
  request_counts: z.object({ processing: z.number(), succeeded: z.number(), errored: z.number(), canceled: z.number(), expired: z.number() }),
  results_url: z.string().nullable(),
});

const ResultLine = z.object({
  custom_id: z.string(),
  result: z.discriminatedUnion("type", [
    z.object({ type: z.literal("succeeded"), message: MessageReply }),
    z.object({ type: z.literal("errored"), error: z.unknown() }),
    z.object({ type: z.literal("canceled") }),
    z.object({ type: z.literal("expired") }),
  ]),
});

// The most a batch of these checks can cost, which it reserves before it is sent. Errored, canceled
// and expired requests are not billed, so it is every request at its most, at the batch price.
export function maxBatchCostUsd(settings: CheckSettings, items: BatchItem[]): number {
  return items.reduce((sum, item) => sum + maxCheckCostUsd(settings, checkRequest(settings, item.query, item.criteria, item.record), "batch"), 0);
}

// Checks everyone in one batch and returns each person's check by customId, one call per answered
// request with latency 0 (a batch's wait is not a search's latency), and the customIds of the
// requests it did not answer. Those also come back as failed checks, which pass nothing.
export async function batchCheck(
  deps: BatchDeps,
  items: BatchItem[],
): Promise<{ checks: Map<string, PersonCheck>; calls: ProviderCall[]; unanswered: string[] }> {
  const { settings, job } = deps;
  const sleep = deps.sleep ?? wait;
  const headers = { "x-api-key": deps.apiKey, "anthropic-version": ANTHROPIC_VERSION };
  // Looking at a batch changes nothing, so a 429 or a server error is tried again.
  const getOptions: RetryOptions = { retries: MAX_RETRIES, retryOn: (status) => status === 429 || status >= 500, timeoutMs: CALL_TIMEOUT_MS, sleep };
  const requests = items.map((item) => ({ custom_id: item.customId, params: checkRequest(settings, item.query, item.criteria, item.record) }));
  const body = JSON.stringify({ requests });
  const requestsHash = createHash("sha256").update(body).digest("hex");
  const ledgerSpec = { provider: "anthropic" as const, model: settings.model, maxCostUsd: maxBatchCostUsd(settings, items) };

  let state = await readBatchState(deps.statePath);
  if (state && state.requestsHash !== requestsHash) throw new Error(`${deps.statePath} belongs to a different batch: use another job name`);
  if (state?.batchId === null) {
    throw new Error(`A batch for ${job.name} may have been created without its id being saved. Look for it in the Console, then delete ${deps.statePath}.`);
  }
  if (!state) {
    const reservationId = await reserveSpend(deps.ledger, job, ledgerSpec);
    // Saved before the batch exists, so a crash between the two is found on the next run.
    state = { requestsHash, reservationId, batchId: null, settled: false };
    await writeState(deps.statePath, state);
    // Only a 429 is tried again: a batch refused with a server error may still have been made.
    const created = await sendWithRetry(deps.fetch, BATCHES_URL, headers, body, {
      retries: MAX_RETRIES,
      retryOn: (status) => status === 429,
      timeoutMs: CALL_TIMEOUT_MS,
      sleep,
    });
    // A 4xx answer, 429 included, refused the batch, so none was made: the reservation is released
    // and the state removed, and the job can start afresh. After a server error one may exist.
    if (created.status >= 400 && created.status < 500) {
      await settleSpend(deps.ledger, job, ledgerSpec, reservationId, 0);
      await rm(deps.statePath);
      throw new Error(`Creating the batch was refused with HTTP ${created.status}: ${created.text.slice(0, 300)}`);
    }
    if (created.status !== 200) throw new Error(`Creating the batch failed with HTTP ${created.status}, so it may exist: ${created.text.slice(0, 300)}`);
    state = { ...state, batchId: BatchStatus.parse(JSON.parse(created.text)).id };
    await writeState(deps.statePath, state);
    job.log(`Created batch ${state.batchId} of ${requests.length} checks.`);
  }
  const batchId = state.batchId;
  if (batchId === null) throw new Error("The batch has no id");

  // The batch's status, or null when the look got no answer: the network failing for a while
  // does not end a wait that can last a day, so the job just looks again at the next poll.
  const look = async () => {
    const answer = await sendWithRetry(deps.fetch, `${BATCHES_URL}/${batchId}`, headers, null, getOptions).catch((error: unknown) => {
      if (error instanceof LostRequestError) return null;
      throw error;
    });
    if (answer === null) return null;
    if (answer.status !== 200) throw new Error(`Looking at batch ${batchId} failed with HTTP ${answer.status}: ${answer.text.slice(0, 300)}`);
    return BatchStatus.parse(JSON.parse(answer.text));
  };
  let status = await look();
  while (status?.processing_status !== "ended") {
    if (status === null) job.log(`Batch ${batchId}: no answer when looking at it; looking again in ${POLL_MS / 1000} s.`);
    else job.log(`Batch ${batchId}: ${status.request_counts.processing} processing, ${status.request_counts.succeeded} succeeded, ${status.request_counts.errored} errored.`);
    await sleep(POLL_MS);
    status = await look();
  }
  if (status.results_url === null) throw new Error(`Batch ${batchId} ended with no results`);
  const results = await sendWithRetry(deps.fetch, status.results_url, headers, null, getOptions);
  if (results.status !== 200) throw new Error(`Reading batch ${batchId}'s results failed with HTTP ${results.status}: ${results.text.slice(0, 300)}`);
  if (deps.resultsPath) await writeFile(deps.resultsPath, results.text);

  const byId = new Map(items.map((item) => [item.customId, item]));
  const checks = new Map<string, PersonCheck>();
  const answered = new Set<string>();
  const calls: ProviderCall[] = [];
  let costUsd = 0;
  const lines = results.text.split("\n").filter((line) => line.trim() !== "");
  // Neither a stray answer nor a second one stops the batch from being settled: either would stop
  // it on every run. A stray one was billed, so its cost is counted.
  for (const line of lines) {
    const { custom_id, result } = ResultLine.parse(JSON.parse(line));
    const item = byId.get(custom_id);
    if (checks.has(custom_id)) {
      job.log(`Batch ${batchId} answered ${custom_id} a second time: that answer is left out.`);
      continue;
    }
    const cost = result.type === "succeeded" ? anthropicCostUsd(settings.model, result.message.usage, "batch") : 0;
    costUsd += cost;
    if (!item) {
      job.log(`Batch ${batchId} answered ${custom_id}, which it was not asked: its cost is counted, its answer left out.`);
      continue;
    }
    if (result.type !== "succeeded") {
      checks.set(custom_id, { personId: item.record.personId, outcome: "failed", problem: `the batch request ${result.type}`, results: [] });
      continue;
    }
    answered.add(custom_id);
    calls.push({ ...usageCall(settings.model, result.message.usage, cost, 0), personId: item.record.personId });
    checks.set(custom_id, readCheckReply(result.message, item.criteria, item.record));
  }
  const unanswered = items.filter((item) => !answered.has(item.customId)).map((item) => item.customId);
  for (const item of items) {
    if (!checks.has(item.customId)) checks.set(item.customId, { personId: item.record.personId, outcome: "failed", problem: "the batch returned no result for it", results: [] });
  }
  if (!state.settled) {
    await settleSpend(deps.ledger, job, ledgerSpec, state.reservationId, costUsd);
    await writeState(deps.statePath, { ...state, settled: true, unanswered });
  }
  return { checks, calls, unanswered };
}

// A batch's saved state, or null when it has none.
export async function readBatchState(path: string): Promise<BatchState | null> {
  const text = await readFile(path, "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  });
  return text === null ? null : BatchState.parse(JSON.parse(text));
}

// Written whole to a file beside it, then renamed over it, so a write cut half way leaves the last
// state as it was, batch id included.
async function writeState(path: string, state: BatchState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, JSON.stringify(state, null, 2));
  await rename(`${path}.tmp`, path);
}
