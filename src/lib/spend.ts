import { sql, type Kysely } from "kysely";
import { z } from "zod";
import { retryOnLostConnection, type Database, type LiveDatabase } from "./db";

const PaidProvider = z.enum(["anthropic", "deepseek", "voyage", "typesafe"]);
export type PaidProvider = z.infer<typeof PaidProvider>;

// One paid call: its tokens, cost, how long the provider took to answer, and the rest of the time
// the call took, which latency leaves out: our pacing to the rate limit, the spend ledger, and
// requests the provider refused with 429 with the waits after them.
export const ProviderCall = z.object({
  provider: PaidProvider,
  model: z.string(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  // Of inputTokens, those read from and written to Anthropic's prompt cache, or for a DeepSeek
  // check those Hive read from its cache, which writes none. Other calls have none.
  cacheReadTokens: z.number().optional(),
  cacheWriteTokens: z.number().optional(),
  costUsd: z.number(),
  latencyMs: z.number(),
  excludedMs: z.number(),
  // The person a criteria check's call was about, so a review of some of them can be costed.
  // Other calls, and checks saved before it was kept, have none.
  personId: z.number().optional(),
});
export type ProviderCall = z.infer<typeof ProviderCall>;

// Hard totals across every job, process and machine that writes to this database.
// Voyage has no cap: it stays inside its free token allowance. TypeSafe has none: only the Jev
// check uses it, held to its own budget.
export const PROVIDER_CAP_USD: Partial<Record<PaidProvider, number>> = { anthropic: 15, deepseek: 30 };

export type Job = {
  name: string;
  // The most the job may spend in all, which reserve_spend holds it to. Live search's job has none:
  // live.reserve_spend holds it to the budgets in live.limits() (migration 0012_live_search).
  budgetUsd?: number;
  log: (line: string) => void;
  // Once aborted, the job reserves no more calls, so it starts no new paid call. Calls already
  // in flight finish and are settled.
  signal?: AbortSignal;
  // Told each change to what the job counts in the ledger: a reservation's maximum when it is made,
  // then the difference when it is settled at its cost. One never settled stays at its maximum.
  count?: (usd: number) => void;
  // Skips the spend line after each call, and the two queries it takes, for a job that reports
  // its spend itself.
  quiet?: boolean;
  // How the job waits before trying the ledger again over a dropped connection.
  sleep?: (ms: number) => Promise<void>;
};

// Where a job's calls are reserved and settled: the owner's login, through which a job passes its
// budget and the provider's cap to reserve_spend, or live search's login, wrapped as { live }. That
// login can only call live.reserve_spend and live.settle_spend, which fix the job, its budgets and
// the caps in the database, so whoever holds its password cannot choose them.
export type Ledger = Kysely<Database> | { live: Kysely<LiveDatabase> };

export type PaidCallSpec = { provider: PaidProvider; model: string; maxCostUsd: number };

export class BudgetExceededError extends Error {
  override name = "BudgetExceededError";
}

export const usd = (amount: number) => `$${amount.toFixed(6)}`;
const budget = (amount: number) => `$${amount.toFixed(2)}`;

// Reserves the call's maximum cost before making it, so a job stops before a call that could
// breach its own budget or the provider's cap. maxCostUsd must be an upper bound on the bill.
// The reservation and the settlement are tried again over a dropped connection. A reservation
// whose reply was lost may have been stored, so it stays counted at its maximum beside the one
// that is used: the ledger can count too much, never too little.
export async function paidCall<T>(
  ledger: Ledger,
  job: Job,
  call: PaidCallSpec,
  run: () => Promise<{ value: T; costUsd: number }>,
): Promise<T> {
  const reservationId = await reserveSpend(ledger, job, call);
  // If run() throws, the reservation stays counted at its maximum: we cannot tell whether the
  // provider billed a call that failed part way.
  const { value, costUsd } = await run();
  await settleSpend(ledger, job, call, reservationId, costUsd);
  return value;
}

// The first half of paidCall, for a call that outlives the process that made it, such as a batch:
// it reserves maxCostUsd and returns the reservation's id, to settle later with settleSpend.
export async function reserveSpend(ledger: Ledger, job: Job, call: PaidCallSpec): Promise<number> {
  job.signal?.throwIfAborted();
  const stopped = (reason: string) =>
    new BudgetExceededError(`Stopped before a ${call.model} call that could cost up to ${usd(call.maxCostUsd)}: ${reason}`);

  if ("live" in ledger) {
    const { rows } = await retryOnLostConnection(
      () => sql<{ reservation_id: number; refusal: null } | { reservation_id: null; refusal: "provider_cap" | "total" | "day" }>`
        select * from live.reserve_spend(${call.provider}, ${call.model}, ${call.maxCostUsd})
      `.execute(ledger.live),
      job.sleep,
    );
    const reservation = rows[0];
    if (!reservation) throw new Error("live.reserve_spend returned no row");
    if (reservation.reservation_id === null) throw stopped(`it would pass live search's ${reservation.refusal} limit`);
    job.count?.(call.maxCostUsd);
    return reservation.reservation_id;
  }

  const budgetUsd = job.budgetUsd;
  if (budgetUsd === undefined) throw new Error(`Job ${job.name} has no budget`);
  const cap = PROVIDER_CAP_USD[call.provider] ?? null;
  const { rows } = await retryOnLostConnection(
    () => sql<{ reservation_id: number | null; provider_spent_usd: number; job_spent_usd: number }>`
      select * from reserve_spend(${call.provider}, ${job.name}, ${call.model}, ${call.maxCostUsd}, ${cap}, ${budgetUsd})
    `.execute(ledger),
    job.sleep,
  );
  const reservation = rows[0];
  if (!reservation) throw new Error("reserve_spend returned no row");
  if (reservation.reservation_id === null) {
    throw stopped(
      cap !== null && reservation.provider_spent_usd + call.maxCostUsd > cap
        ? `${call.provider} has ${usd(cap - reservation.provider_spent_usd)} left of its ${budget(cap)} cap`
        : `job ${job.name} has ${usd(budgetUsd - reservation.job_spent_usd)} left of its ${budget(budgetUsd)} budget`,
    );
  }
  job.count?.(call.maxCostUsd);
  return reservation.reservation_id;
}

// Replaces a reservation with the call's actual cost and prints the job's running total.
export async function settleSpend(ledger: Ledger, job: Job, call: PaidCallSpec, reservationId: number, costUsd: number): Promise<void> {
  try {
    await retryOnLostConnection<unknown>(
      () =>
        "live" in ledger
          ? sql`select live.settle_spend(${reservationId}, ${costUsd})`.execute(ledger.live)
          : ledger.updateTable("spend").set({ cost_usd: costUsd, settled_at: new Date() }).where("id", "=", reservationId).execute(),
      job.sleep,
    );
  } catch (error) {
    throw new Error(`A ${call.model} call was made but its cost could not be recorded in the spend ledger; it stays counted at its maximum`, {
      cause: error,
    });
  }
  job.count?.(costUsd - call.maxCostUsd);
  if (costUsd > call.maxCostUsd) {
    throw new Error(
      `${call.model} cost ${usd(costUsd)} but only ${usd(call.maxCostUsd)} was reserved: ` +
        "the provider cap may have been passed, so fix this call's maxCostUsd before running again",
    );
  }

  // Live search's login cannot read the ledger's totals.
  if (job.quiet || "live" in ledger) return;
  const cap = PROVIDER_CAP_USD[call.provider] ?? null;
  const jobTotal = await jobSpentUsd(ledger, job.name);
  const providerTotal = await spentUsd(ledger, call.provider);
  const capText = cap === null ? "" : ` of ${budget(cap)}`;
  const budgetText = job.budgetUsd === undefined ? "" : ` of ${budget(job.budgetUsd)} job budget`;
  job.log(`[${job.name}] spent ${usd(jobTotal)}${budgetText}; ${call.provider} total ${usd(providerTotal)}${capText}`);
}

export function spentUsd(db: Kysely<Database>, provider: PaidProvider): Promise<number> {
  return sumSpend(db, "provider", provider);
}

export function jobSpentUsd(db: Kysely<Database>, job: string): Promise<number> {
  return sumSpend(db, "job", job);
}

async function sumSpend(db: Kysely<Database>, column: "provider" | "job", value: string): Promise<number> {
  const row = await db
    .selectFrom("spend")
    .select(sql<number>`coalesce(sum(coalesce(cost_usd, reserved_usd)), 0)`.as("total"))
    .where(column, "=", value)
    .executeTakeFirstOrThrow();
  return row.total;
}
