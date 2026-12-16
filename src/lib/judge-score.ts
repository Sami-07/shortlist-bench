import type { Kysely } from "kysely";
import { z } from "zod";
import type { Database, SiteDatabase } from "./db";
import { Criterion } from "./funnel-criteria";
import { CheckOutcome } from "./search-detail";

// How a judge did on the judge check's pairs, in the shape the database stores for the site.

// One pair as judged: the criterion's truth by hidden facts and the judge's verdict, or null when
// its reply about that person was refused, cut off or could not be read.
export const JudgedPair = z.object({
  searchId: z.string(),
  personId: z.number(),
  // The criterion's number in its search, from 0.
  criterion: z.number(),
  field: Criterion.shape.field,
  evidence: z.enum(["notes", "profile", "past_search"]),
  truth: z.boolean(),
  verdict: z.boolean().nullable(),
});
export type JudgedPair = z.infer<typeof JudgedPair>;

// count out of of, with its 95% interval. All three are null when of is 0.
export const Rate = z.object({ count: z.number(), of: z.number(), value: z.number().nullable(), low: z.number().nullable(), high: z.number().nullable() });
export type Rate = z.infer<typeof Rate>;

// pairs counts every pair; judged only those with a verdict. False passes are counted over the
// false pairs judged, false fails over the true pairs judged.
export const Split = z.object({ pairs: z.number(), judged: z.number(), accuracy: Rate, falsePass: Rate, falseFail: Rate });
export type Split = z.infer<typeof Split>;

export const JudgeScore = Split.extend({ byField: z.record(z.string(), Split), byEvidence: z.record(z.string(), Split) });
export type JudgeScore = z.infer<typeof JudgeScore>;

const Z_95 = 1.96;

// Wilson's score interval: unlike the plain p plus or minus 1.96 standard errors, it never leaves
// 0 to 1 and stays honest near them, where a good judge's accuracy sits.
export function rate(count: number, of: number): Rate {
  if (of === 0) return { count, of, value: null, low: null, high: null };
  const p = count / of;
  const shrink = 1 + (Z_95 * Z_95) / of;
  const centre = (p + (Z_95 * Z_95) / (2 * of)) / shrink;
  const half = (Z_95 * Math.sqrt((p * (1 - p)) / of + (Z_95 * Z_95) / (4 * of * of))) / shrink;
  return { count, of, value: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

function split(pairs: JudgedPair[]): Split {
  const judged = pairs.filter((pair) => pair.verdict !== null);
  const falses = judged.filter((pair) => !pair.truth);
  const trues = judged.filter((pair) => pair.truth);
  return {
    pairs: pairs.length,
    judged: judged.length,
    accuracy: rate(judged.filter((pair) => pair.verdict === pair.truth).length, judged.length),
    falsePass: rate(falses.filter((pair) => pair.verdict === true).length, falses.length),
    falseFail: rate(trues.filter((pair) => pair.verdict === false).length, trues.length),
  };
}

export function scoreJudge(pairs: JudgedPair[]): JudgeScore {
  const groups = (key: (pair: JudgedPair) => string) => {
    const grouped = Map.groupBy(pairs, key);
    return Object.fromEntries([...grouped].map(([name, members]) => [name, split(members)]));
  };
  return { ...split(pairs), byField: groups((pair) => pair.field), byEvidence: groups((pair) => pair.evidence) };
}

export const Comparison = z.object({ pairs: z.number(), onlyFirstRight: z.number(), onlySecondRight: z.number(), pValue: z.number(), real: z.boolean() });
export type Comparison = z.infer<typeof Comparison>;

// Two judges judged the same pairs, so they are compared pair by pair (McNemar's exact test).
// Pairs both got right or both got wrong say nothing about which is better; of the pairs only
// one got right, equally good judges would each take about half. pValue is the chance of a split
// at least as uneven as the one seen if they were equally good, counting both directions; under
// 0.05 the difference is called real. Pairs either judge gave no verdict on are left out.
export function compareJudges(first: JudgedPair[], second: JudgedPair[]): Comparison {
  const key = (pair: JudgedPair) => `${pair.searchId} ${pair.personId} ${pair.criterion}`;
  const seconds = new Map(second.map((pair) => [key(pair), pair]));
  let pairs = 0;
  let onlyFirstRight = 0;
  let onlySecondRight = 0;
  for (const pair of first) {
    const other = seconds.get(key(pair));
    if (pair.verdict === null || other === undefined || other.verdict === null) continue;
    pairs++;
    const firstRight = pair.verdict === pair.truth;
    const secondRight = other.verdict === other.truth;
    if (firstRight && !secondRight) onlyFirstRight++;
    if (secondRight && !firstRight) onlySecondRight++;
  }
  // Two-sided exact binomial test with p = 1/2: twice the chance of the smaller side or fewer.
  const n = onlyFirstRight + onlySecondRight;
  let term = 0.5 ** n;
  let tail = 0;
  for (let k = 0; k <= Math.min(onlyFirstRight, onlySecondRight); k++) {
    tail += term;
    term = (term * (n - k)) / (k + 1);
  }
  const pValue = Math.min(1, 2 * tail);
  return { pairs, onlyFirstRight, onlySecondRight, pValue, real: pValue < 0.05 };
}

// What the judge check stores for each judge. outcomes counts calls by how their reply was read:
// a refused, cut-off or unreadable reply judges none of its pairs. latencyMs is the median and
// 90th percentile of live calls, and null for the batch API, whose wait says nothing about a
// model's speed. comparisons holds this judge against each other judge, on the same pairs.
export const StoredJudge = z.object({
  judge: z.enum(["haiku", "sonnet", "deepseek"]),
  model: z.string(),
  settings: z.record(z.string(), z.unknown()),
  calls: z.number(),
  outcomes: z.record(CheckOutcome, z.number()),
  costUsd: z.number(),
  latencyMs: z.object({ median: z.number(), p90: z.number() }).nullable(),
  score: JudgeScore,
  comparisons: z.record(z.string(), Comparison),
});
export type StoredJudge = z.infer<typeof StoredJudge>;

export async function readJudgeChecks(site: Kysely<SiteDatabase>): Promise<StoredJudge[]> {
  const rows = await site.selectFrom("bench.judge_check").select("result").orderBy("judge").execute();
  return rows.map((row) => StoredJudge.parse(row.result));
}

// Replaces every stored judge with these in one transaction, so the judges stored were always
// compared with each other.
export async function replaceJudgeChecks(owner: Kysely<Database>, judges: StoredJudge[]): Promise<void> {
  await owner.transaction().execute(async (trx) => {
    await trx.deleteFrom("bench.judge_check").execute();
    await trx
      .insertInto("bench.judge_check")
      .values(judges.map((judge) => ({ judge: judge.judge, result: JSON.stringify(StoredJudge.parse(judge)) })))
      .execute();
  });
}
