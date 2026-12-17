import type { Kysely } from "kysely";
import { z } from "zod";
import type { Database, SiteDatabase } from "./db";
import { Criterion } from "./funnel-criteria";
import { CheckOutcome } from "./search-detail";

// How a judge did on the judge check's pairs, in the shape the database stores for the site.

// One pair as judged: the criterion's truth by hidden facts and the verdict the judge gave, or null
// when its reply about that person was refused, cut off or could not be read. A pass counts as a
// pass even when its quote is not in the record; unproven marks such a pass.
export const JudgedPair = z.object({
  searchId: z.string(),
  personId: z.number(),
  // The criterion's number in its search, from 0.
  criterion: z.number(),
  field: Criterion.shape.field,
  evidence: z.enum(["notes", "profile", "past_search"]),
  truth: z.boolean(),
  verdict: z.boolean().nullable(),
  unproven: z.boolean(),
});
export type JudgedPair = z.infer<typeof JudgedPair>;

// count out of of, with its 95% interval. All three are null when of is 0.
export const Rate = z.object({ count: z.number(), of: z.number(), value: z.number().nullable(), low: z.number().nullable(), high: z.number().nullable() });
export type Rate = z.infer<typeof Rate>;

// A pair with no verdict is wrong: it counts against accuracy. It stays among the false or true
// pairs the two error rates are taken over, but is neither a false pass nor a false fail, so the
// error rates count only wrong verdicts given, and 1 - accuracy = (false passes + false fails +
// no verdict) / pairs. unprovenPasses counts the passes whose quote is not in the record, right
// or wrong.
export const Split = z.object({ pairs: z.number(), noVerdict: z.number(), unprovenPasses: z.number(), accuracy: Rate, falsePass: Rate, falseFail: Rate });
export type Split = z.infer<typeof Split>;

// nearMissesLetThrough counts the near-misses, people who miss exactly one criterion of a search,
// that the judge passed on every criterion, so a search would wrongly take them. A call with no
// verdict lets no one through. Each near-miss is one call, so they are independent.
export const JudgeScore = Split.extend({ nearMissesLetThrough: Rate, byField: z.record(z.string(), Split), byEvidence: z.record(z.string(), Split) });
export type JudgeScore = z.infer<typeof JudgeScore>;

const Z_95 = 1.96;

// Wilson's score interval: unlike the plain p plus or minus 1.96 standard errors, it never leaves
// 0 to 1 and stays honest near them, where a good judge's accuracy sits. size is how many
// independent pairs the count is worth (effectiveSize); it is of when every pair is independent.
export function rate(count: number, of: number, size: number): Rate {
  if (of === 0) return { count, of, value: null, low: null, high: null };
  const p = count / of;
  const shrink = 1 + (Z_95 * Z_95) / size;
  const centre = (p + (Z_95 * Z_95) / (2 * size)) / shrink;
  const half = (Z_95 * Math.sqrt((p * (1 - p)) / size + (Z_95 * Z_95) / (4 * size * size))) / shrink;
  return { count, of, value: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

const callOf = (pair: JudgedPair) => `${pair.searchId} ${pair.personId}`;

// How many independent pairs these pairs are worth. The pairs of one call are one reply about one
// person, so they can be right or wrong together. At worst every call's pairs all go the same way,
// and then pairs counted m1, m2, ... per call are worth (m1 + m2 + ...)^2 / (m1^2 + m2^2 + ...)
// independent ones (Kish's effective sample size): the number of calls when each gives the same
// number of pairs, and every pair when each call gives one, as in a split by field. An interval at
// this size is never too narrow, though it can be wider than needed.
export function effectiveSize(pairs: JudgedPair[]): number {
  const perCall = [...Map.groupBy(pairs, callOf).values()].map((members) => members.length);
  const total = perCall.reduce((sum, count) => sum + count, 0);
  const squares = perCall.reduce((sum, count) => sum + count * count, 0);
  return squares === 0 ? 0 : (total * total) / squares;
}

function split(pairs: JudgedPair[]): Split {
  const share = (members: JudgedPair[], counted: (pair: JudgedPair) => boolean) => rate(members.filter(counted).length, members.length, effectiveSize(members));
  const falses = pairs.filter((pair) => !pair.truth);
  const trues = pairs.filter((pair) => pair.truth);
  return {
    pairs: pairs.length,
    noVerdict: pairs.filter((pair) => pair.verdict === null).length,
    unprovenPasses: pairs.filter((pair) => pair.unproven).length,
    accuracy: share(pairs, (pair) => pair.verdict === pair.truth),
    falsePass: share(falses, (pair) => pair.verdict === true),
    falseFail: share(trues, (pair) => pair.verdict === false),
  };
}

export function scoreJudge(pairs: JudgedPair[]): JudgeScore {
  const groups = (key: (pair: JudgedPair) => string) => {
    const grouped = Map.groupBy(pairs, key);
    return Object.fromEntries([...grouped].map(([name, members]) => [name, split(members)]));
  };
  const nearMisses = [...Map.groupBy(pairs, callOf).values()].filter((members) => members.filter((pair) => !pair.truth).length === 1);
  const letThrough = nearMisses.filter((members) => members.every((pair) => pair.verdict === true)).length;
  return {
    ...split(pairs),
    nearMissesLetThrough: rate(letThrough, nearMisses.length, nearMisses.length),
    byField: groups((pair) => pair.field),
    byEvidence: groups((pair) => pair.evidence),
  };
}

export const Comparison = z.object({
  calls: z.number(),
  pairs: z.number(),
  difference: z.number(),
  firstBetter: z.number(),
  secondBetter: z.number(),
  pValue: z.number(),
});
export type Comparison = z.infer<typeof Comparison>;

// Two judges judged the same pairs. difference is the first's accuracy minus the second's, a pair
// with no verdict being wrong for either. The pairs of one call are not independent, so the test
// counts calls (an exact sign test): the judge that got more of a call's pairs right takes that
// call, and calls they tie on say nothing either way. pValue is the chance of calls splitting at
// least as unevenly as these did if the two judges were equally good, counting both directions.
export function compareJudges(first: JudgedPair[], second: JudgedPair[]): Comparison {
  const key = (pair: JudgedPair) => `${callOf(pair)} ${pair.criterion}`;
  const seconds = new Map(second.map((pair) => [key(pair), pair]));
  if (seconds.size !== first.length || second.length !== first.length) throw new Error("Two judges can be compared only on the same pairs");
  const leadByCall = new Map<string, number>();
  let lead = 0;
  for (const pair of first) {
    const other = seconds.get(key(pair));
    if (!other) throw new Error(`Two judges can be compared only on the same pairs: the second has no ${key(pair)}`);
    const pairLead = Number(pair.verdict === pair.truth) - Number(other.verdict === other.truth);
    lead += pairLead;
    leadByCall.set(callOf(pair), (leadByCall.get(callOf(pair)) ?? 0) + pairLead);
  }
  const firstBetter = [...leadByCall.values()].filter((callLead) => callLead > 0).length;
  const secondBetter = [...leadByCall.values()].filter((callLead) => callLead < 0).length;
  const pValue = signTest(firstBetter, secondBetter);
  return { calls: leadByCall.size, pairs: first.length, difference: first.length === 0 ? 0 : lead / first.length, firstBetter, secondBetter, pValue };
}

// Two-sided exact sign test, a binomial test with p = 1/2 over the cases one side won: twice the
// chance of the smaller side or fewer, at most 1. Ties are left out before.
export function signTest(firstBetter: number, secondBetter: number): number {
  const n = firstBetter + secondBetter;
  let term = 0.5 ** n;
  let tail = 0;
  for (let k = 0; k <= Math.min(firstBetter, secondBetter); k++) {
    tail += term;
    term = (term * (n - k)) / (k + 1);
  }
  return Math.min(1, 2 * tail);
}

// What any page showing the judge check must print beside it, stored with every judge.
export const JUDGE_CHECK_MEANING =
  "Measured only on records that hold the answer, with people chosen because they meet or miss one criterion, so it is likely higher than in a real search. It is not the Results page's criteria-check accuracy. Nobody who meets a whole search is drawn, so the check does not measure how often a right person is wrongly rejected.";
const NOTES_WRITER_CAVEAT =
  "DeepSeek V4.1 Flash also wrote the notes the judges read, so it may find its own wording easier to read. Truth comes from the hidden facts, not the notes, so the scoring is not circular.";
export const JUDGE_CHECK_CAVEATS = [
  NOTES_WRITER_CAVEAT,
  "The criteria check's prompt was written from Haiku's own mistakes on the dev briefs, which may favour Haiku.",
  "Accuracy counts each criterion by itself, including on people who fail the search anyway. When none of a person's jobs meets every job criterion, the answer depends on which job the model judges them by.",
  "The count of near-misses let through, people who miss exactly one criterion but were passed on all three, was added after Sonnet's and DeepSeek's results had been seen.",
];
// Jev's in place of JUDGE_CHECK_CAVEATS: it reads questions written for it, not the criteria check's prompt.
export const JEV_CHECK_CAVEATS = [
  NOTES_WRITER_CAVEAT,
  "Jev 1.16 only answers yes or no. Claude Sonnet 5.5, at high thinking, wrote its questions from each search before any Jev answer was seen, and code compared the years, required one job to meet every job requirement and combined the answers. So its row measures that whole set-up, not Jev alone. It gives no quote from the record as proof, so its yes cannot be checked.",
  "The instructions Sonnet wrote these questions from held hints learned from earlier mistakes. The questions for the 30 test searches were written without them.",
  "Accuracy counts each criterion by itself, including on people who fail the search anyway. When none of a person's jobs meets every job criterion, code judges the jobs that come closest, and a criterion they disagree on fails.",
];

// What the judge check stores for each judge. thinking is its thinking or effort setting in words.
// outcomes counts calls by how their reply was read: a refused, cut-off or unreadable reply gives
// none of its pairs a verdict. latencyMs is the median and 90th percentile of live calls, and null
// for the batch API, whose wait says nothing about a model's speed. comparisons holds this judge
// against each other judge, on the same pairs. meaning and caveats are JUDGE_CHECK_MEANING and
// JUDGE_CHECK_CAVEATS, or JEV_CHECK_CAVEATS for Jev, kept with the numbers they qualify. Only Jev
// has sameQuestions: another model given Jev's questions, its answers combined by the same code, and
// Jev compared with it on the same pairs, to show how much of Jev's score comes from the questions.
export const StoredJudge = z.object({
  judge: z.enum(["haiku", "sonnet", "deepseek", "jev"]),
  model: z.string(),
  settings: z.record(z.string(), z.unknown()),
  thinking: z.string(),
  calls: z.number(),
  outcomes: z.record(CheckOutcome, z.number()),
  costUsd: z.number(),
  latencyMs: z.object({ median: z.number(), p90: z.number() }).nullable(),
  score: JudgeScore,
  comparisons: z.record(z.string(), Comparison),
  meaning: z.string(),
  caveats: z.array(z.string()),
  sameQuestions: z.object({ model: z.string(), thinking: z.string(), score: JudgeScore, comparison: Comparison }).optional(),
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
