import type { Kysely } from "kysely";
import { z } from "zod";
import type { Database } from "./db";
import { deepseekCostUsd } from "./prices";
import { paidCall, type Job } from "./spend";

export const NOTES_MODEL = "deepseek-ai/deepseek-v4.1-flash-1214";
export const HIVE_URL = "https://api-cdn.thehive.ai/api/v3/chat/completions";
const REQUEST_TIMEOUT_MS = 120_000;
// Timers may stand still while a laptop sleeps, so each request also checks the wall clock this
// often, and one that was in flight when the laptop slept times out soon after it wakes.
const WATCH_EVERY_MS = 1_000;
// While Hive does not answer, the whole job waits, then sends a single call, doubling the wait
// after each one that fails up to a minute. It stops once it has waited this long in one outage.
const FIRST_PAUSE_MS = 2_000;
const MAX_PAUSE_MS = 60_000;
const MAX_OUTAGE_MS = 30 * 60_000;

// One paid call. Written to disk before the call is made and again when its reply arrives, so a
// crash in between leaves a record of a call that may have been billed. latencyMs is from sending
// the request to its whole reply; calls saved before it was measured have none.
export const HiveCall = z.object({
  startedAt: z.string(),
  reply: z.object({ status: z.number(), body: z.string(), costUsd: z.number(), latencyMs: z.number().optional() }).optional(),
  error: z.string().optional(),
});
export type HiveCall = z.infer<typeof HiveCall>;

// Hive refused the account: out of credit, or the key was rejected. No later call can succeed.
export class HiveRefusedError extends Error {
  override name = "HiveRefusedError";
}

// Hive did not answer for the whole of the longest outage the job waits through.
export class HiveUnavailableError extends Error {
  override name = "HiveUnavailableError";
}

// Thrown to unwind a person's work once the job has stopped; the cause is kept in `stopped`.
export class JobStopped extends Error {}

export type Hive = {
  // Calls Hive until it answers and returns the answered call. Each try is a new call from
  // `newCall`, added to `calls` and saved with `save` before it is sent, and saved again with
  // its reply. Throws JobStopped once the job has stopped.
  call<T extends HiveCall>(
    calls: T[],
    newCall: (startedAt: string) => T,
    save: () => Promise<void>,
    prompt: { system: string; user: string },
    maxTokens: number,
    temperature?: number,
    thinking?: HiveThinking,
  ): Promise<T>;
  // Stops the job: no new call starts, and the first cause is kept.
  stop(error: Error): void;
  readonly stopped: Error | null;
  // What the calls of this run cost, and how many got no answer.
  readonly spending: { spentUsd: number; promptTokens: number; cachedTokens: number; unansweredCalls: number };
};

export type HiveDeps = {
  db: Kysely<Database>;
  job: Job;
  fetch: typeof globalThis.fetch;
  apiKey: string;
  requestsPerSecond: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (line: string) => void;
};

// The job's one way to call Hive. Calls start no faster than the rate limit, each is recorded in
// the ledger, and a call Hive does not answer pauses everyone (an outage) rather than using up a
// person's tries. A refused account, the budget, or failing to save to disk or to the ledger
// stops the job.
export function openHive(deps: HiveDeps): Hive {
  const { db, job, sleep, now, log } = deps;
  const spending = { spentUsd: 0, promptTokens: 0, cachedTokens: 0, unansweredCalls: 0 };
  let stopped: Error | null = null;
  const stop = (error: Error) => {
    stopped ??= error;
  };

  const interval = 1000 / deps.requestsPerSecond;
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
  // Waits until a call may start, and returns what to call once it has been sent.
  const turn = async (): Promise<() => void> => {
    for (;;) {
      if (stopped) throw new JobStopped();
      if (!outage) {
        await waitTurn();
        if (!outage && !stopped) return () => {};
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
        log(`Hive is not answering (${outage.problem}); calls are paused, trying one again in ${Math.round(pause / 1000)} s`);
        await sleep(pause);
        if (outage) {
          outage.pausedMs += pause;
          outage.nextPauseMs = Math.min(pause * 2, MAX_PAUSE_MS);
        }
        if (stopped) throw new JobStopped();
        await waitTurn();
        return finish;
      } catch (error) {
        finish();
        throw error;
      }
    }
  };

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
      const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
      return { status: response.status, text, retryAfterMs };
    } finally {
      clearInterval(watch);
    }
  };

  // Makes one paid call into `entry`, saved in `calls` on disk before it is sent. A request that
  // gets no reply is kept as a possibly billed call with its error. A reply is saved before the
  // ledger is settled, so a paid reply is never lost.
  type Outcome = { answered: true } | { answered: false; problem: string; retryAfterMs: number | null };
  const send = async <T extends HiveCall>(
    calls: T[],
    entry: T,
    save: () => Promise<void>,
    body: string,
    maxCostUsd: number,
  ): Promise<Outcome> => {
    let retryAfterMs: number | null = null;
    try {
      const notSent = await paidCall(db, job, { provider: "deepseek", model: NOTES_MODEL, maxCostUsd }, async () => {
        calls.push(entry);
        try {
          await save();
        } catch (error) {
          calls.splice(calls.indexOf(entry), 1);
          return { value: error, costUsd: 0 };
        }
        let reply: Awaited<ReturnType<typeof post>>;
        const sentAt = now();
        try {
          reply = await post(body);
        } catch (error) {
          entry.error = error instanceof Error ? error.message : String(error);
          await save();
          throw new NoReplyError(entry.error);
        }
        retryAfterMs = reply.retryAfterMs;
        const refused = refusal(reply.status);
        if (refused) {
          entry.error = refused;
          await save();
          throw new HiveRefusedError(refused);
        }
        const usage = hiveUsage(reply.text);
        // Without a usage report the call is counted at its maximum.
        const costUsd = usage ? deepseekCostUsd(usage) : maxCostUsd;
        if (usage) {
          spending.promptTokens += usage.prompt_tokens;
          spending.cachedTokens += usage.prompt_tokens_details?.cached_tokens ?? 0;
        }
        entry.reply = { status: reply.status, body: reply.text, costUsd, latencyMs: now() - sentAt };
        await save();
        return { value: null, costUsd };
      });
      if (notSent !== null) {
        const why = notSent instanceof Error ? notSent.message : String(notSent);
        throw new Error(`No call was made: ${why}`, { cause: notSent });
      }
    } catch (error) {
      if (error instanceof NoReplyError || error instanceof HiveRefusedError) spending.spentUsd += maxCostUsd;
      if (!(error instanceof NoReplyError)) throw error;
      spending.unansweredCalls++;
      return { answered: false, problem: error.message, retryAfterMs: null };
    }
    spending.spentUsd += entry.reply?.costUsd ?? maxCostUsd;
    if (entry.reply && unanswered(entry.reply.status)) {
      spending.unansweredCalls++;
      return { answered: false, problem: `HTTP ${entry.reply.status}`, retryAfterMs };
    }
    return { answered: true };
  };

  const call: Hive["call"] = async (calls, newCall, save, prompt, maxTokens, temperature, thinking) => {
    const { body, maxCostUsd } = hiveRequest(prompt, maxTokens, temperature, thinking);
    for (;;) {
      const release = await turn();
      const entry = newCall(new Date(now()).toISOString());
      let outcome: Outcome;
      try {
        outcome = await send(calls, entry, save, body, maxCostUsd);
      } finally {
        release();
      }
      if (outcome.answered) {
        if (outage) log("Hive is answering again; carrying on");
        outage = null;
        return entry;
      }
      if (!outage) {
        outage = { problem: outcome.problem, nextPauseMs: FIRST_PAUSE_MS, pausedMs: 0 };
        log(`Hive did not answer a call (${outcome.problem}); pausing new calls`);
      }
      outage.problem = outcome.problem;
      if (outcome.retryAfterMs !== null) {
        outage.nextPauseMs = Math.min(Math.max(outage.nextPauseMs, outcome.retryAfterMs), MAX_PAUSE_MS);
      }
    }
  };

  return {
    call,
    stop,
    get stopped() {
      return stopped;
    },
    spending,
  };
}

// Statuses that mean Hive did not handle the call: a timeout, the rate limit, or a fault on its
// side. They are not attempts; Hive does not say whether it bills them, so each stays counted at
// its reserved maximum.
const unanswered = (status: number) => status === 408 || status === 429 || status >= 500;

// A call Hive answered, as opposed to one it never handled. Only these count as tries.
export const answered = (call: HiveCall) => call.reply !== undefined && !unanswered(call.reply.status);

// Why Hive refused the account, or null when it did not.
function refusal(status: number): string | null {
  if (status === 405) return "HTTP 405: the Hive account is out of credit; add Organization Credit, then run again";
  if (status === 401 || status === 403) return `HTTP ${status}: Hive rejected the key; check DEEPSEEK_API_KEY`;
  return null;
}

// The request was sent and no reply came back, so it may have been billed.
class NoReplyError extends Error {}

// Thinking for a call: its effort and the most thinking tokens it may use. Calls have it off
// unless they ask.
export type HiveThinking = { effort: "low" | "high" | "max"; maxTokens: number };

// A chat completion request to the notes model in json mode, and the most it can cost: a token is
// at least one byte, so the prompt's bytes, plus room for the chat template, bound its tokens, each
// priced at the full input rate. Hive does not say whether thinking tokens count inside
// max_completion_tokens, so a call that thinks is bounded by both caps added together.
export function hiveRequest(
  prompt: { system: string; user: string },
  maxTokens: number,
  temperature?: number,
  thinking?: HiveThinking,
): { body: string; maxCostUsd: number } {
  const body = JSON.stringify({
    model: NOTES_MODEL,
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    response_format: { type: "json_object" },
    reasoning_effort: thinking?.effort ?? "none",
    ...(thinking === undefined ? {} : { max_thinking_tokens: thinking.maxTokens }),
    max_completion_tokens: maxTokens,
    ...(temperature === undefined ? {} : { temperature }),
  });
  const promptBytes = Buffer.byteLength(prompt.system) + Buffer.byteLength(prompt.user);
  const completionTokens = maxTokens + (thinking?.maxTokens ?? 0);
  return { body, maxCostUsd: deepseekCostUsd({ prompt_tokens: promptBytes + 256, completion_tokens: completionTokens }) };
}

const HiveUsage = z.object({
  usage: z.object({
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
    prompt_tokens_details: z.object({ cached_tokens: z.number() }).nullish(),
    completion_tokens_details: z.object({ reasoning_tokens: z.number() }).nullish(),
  }),
});

// The usage a Hive response reports, or null when its body is not json or reports none.
export function hiveUsage(body: string): z.infer<typeof HiveUsage>["usage"] | null {
  const parsed = HiveUsage.safeParse(safeJson(body));
  return parsed.success ? parsed.data.usage : null;
}
const HiveChoice = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullable() }), finish_reason: z.string().nullable() }))
    .min(1),
});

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

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
