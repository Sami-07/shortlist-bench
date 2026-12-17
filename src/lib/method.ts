import { sql, type Kysely } from "kysely";
import { z } from "zod";
import { factAgreement } from "./criteria-truth";
import type { SiteDatabase } from "./db";
import { pipelineLabel } from "./pipelines";
import { mean, median } from "./results";
import { CriteriaTruth, SearchDetail } from "./search-detail";

// What the Method page reads from the database, through the site's login: the criteria check's
// agreement with the hidden facts in the published run, the fixed and adaptive review compared on
// the test briefs, and the judge check. Each is null until the data exists, and the page then
// leaves its section out.

export type CheckAgreement = { label: string; agree: number; scored: number; falsePass: number; falseFail: number };

export type Review = { pageSize: number; emptyPages: number; depth: number };
export type ReviewResult = {
  runId: number;
  review: Review;
  recallAt100: number;
  precisionAt10: number;
  precisionAt30: number;
  // The mean number of people the criteria check read per search.
  reviewed: number;
  // Null when the run's Haiku check went through the batch API, which has no latency to show.
  medianLatencyMs: number | null;
  costUsd: number;
};

export type MethodRun = {
  runId: number;
  set: "test" | "dev";
  briefs: number;
  batchPipelines: string[];
  agreement: CheckAgreement[];
  // The fixed review, then the adaptive one, on the same test briefs.
  reviews: [ReviewResult, ReviewResult] | null;
};

const Rate = z.object({ count: z.number(), of: z.number(), value: z.number().nullable(), low: z.number().nullable(), high: z.number().nullable() });
export type Rate = z.infer<typeof Rate>;

// Only the parts of a stored judge (StoredJudge on feat/judge-check) the page shows.
const Judge = z.object({
  judge: z.string(),
  model: z.string(),
  thinking: z.string(),
  // Null for the batch API, whose wait says nothing about a model's speed.
  latencyMs: z.object({ median: z.number(), p90: z.number() }).nullable(),
  score: z.object({ pairs: z.number(), accuracy: Rate, falsePass: Rate, falseFail: Rate }),
  meaning: z.string(),
  caveats: z.array(z.string()),
});
export type Judge = z.infer<typeof Judge>;

const RunRow = z.object({
  commit: z.string().nullable(),
  data: z.string().nullable().default(null),
  briefs: z.array(z.object({ id: z.string(), set: z.enum(["dev", "test"]) })),
  criteriaCheck: z.object({ depth: z.number(), pageSize: z.number().optional(), emptyPages: z.number().optional() }).optional(),
  batchPipelines: z.array(z.string()).default([]),
});
type RunRow = z.infer<typeof RunRow>;

const HAIKU = "full_funnel_haiku";

// Runs saved before reviews had pages checked their top depth people at once.
const reviewOf = (check: NonNullable<RunRow["criteriaCheck"]>): Review => ({
  pageSize: check.pageSize ?? check.depth,
  emptyPages: check.emptyPages ?? 1,
  depth: check.depth,
});
export const isAdaptive = (review: Review) => review.pageSize < review.depth;

export async function readMethodRun(site: Kysely<SiteDatabase>): Promise<MethodRun | null> {
  const published = await site.selectFrom("bench.run").select(["id", "settings"]).where("published", "=", true).executeTakeFirst();
  if (!published) return null;
  const settings = RunRow.parse(published.settings);
  // Scored as the Results page scores a run: its test briefs, or its dev briefs when it has none.
  const set = settings.briefs.some((brief) => brief.set === "test") ? "test" : "dev";
  const scored = settings.briefs.filter((brief) => brief.set === set).map((brief) => brief.id);

  const judged = scored.length === 0 ? [] : await site
    .selectFrom("bench.result")
    .select(["pipeline", "detail", "criteria_truth"])
    .where("run_id", "=", published.id)
    .where("brief_id", "in", scored)
    .where("criteria_truth", "is not", null)
    .execute();
  const totals = new Map<string, CheckAgreement>();
  for (const row of judged) {
    const total = totals.get(row.pipeline) ?? { label: pipelineLabel(row.pipeline), agree: 0, scored: 0, falsePass: 0, falseFail: 0 };
    for (const field of factAgreement(SearchDetail.parse(row.detail), CriteriaTruth.parse(row.criteria_truth))) {
      total.agree += field.agree;
      total.scored += field.scored;
      total.falsePass += field.falsePass;
      total.falseFail += field.falseFail;
    }
    totals.set(row.pipeline, total);
  }

  return {
    runId: published.id,
    set,
    briefs: scored.length,
    batchPipelines: settings.batchPipelines.map(pipelineLabel),
    agreement: [...totals.values()].filter((total) => total.scored > 0),
    reviews: set === "test" ? await readReviews(site, published.id, settings, scored) : null,
  };
}

// The fixed and adaptive review are compared only between two finished runs of the Haiku full
// funnel made from the same commit and the same chunks and embeddings, each scored on the same test
// briefs: the published run, and the newest other run that reviewed the other way.
async function readReviews(site: Kysely<SiteDatabase>, publishedId: number, published: RunRow, briefIds: string[]): Promise<[ReviewResult, ReviewResult] | null> {
  if (!published.criteriaCheck || published.commit === null || published.data === null) return null;
  const publishedReview = reviewOf(published.criteriaCheck);
  const others = await site
    .selectFrom("bench.run")
    .select(["id", "settings"])
    .where("status", "=", "finished")
    .where("id", "!=", publishedId)
    .where(sql<boolean>`settings ->> 'commit' = ${published.commit} and settings ->> 'data' = ${published.data}`)
    .orderBy("id", "desc")
    .execute();
  const other = others
    .map((run) => ({ id: run.id, settings: RunRow.parse(run.settings) }))
    .find((run) => run.settings.criteriaCheck && isAdaptive(reviewOf(run.settings.criteriaCheck)) !== isAdaptive(publishedReview));
  if (!other?.settings.criteriaCheck) return null;

  const rows = await site
    .selectFrom("bench.result")
    .select(["run_id", "brief_id", "recall_at_100", "precision_at_10", "precision_at_30", "latency_ms", "cost_usd", sql<number>`jsonb_array_length(detail -> 'checked')`.as("reviewed")])
    .where("run_id", "in", [publishedId, other.id])
    .where("pipeline", "=", HAIKU)
    .where("brief_id", "in", briefIds)
    .execute();
  const resultOf = (runId: number, settings: RunRow, review: Review): ReviewResult | null => {
    const own = rows.filter((row) => row.run_id === runId);
    if (own.length !== briefIds.length) return null;
    return {
      runId,
      review,
      recallAt100: mean(own.map((row) => row.recall_at_100)),
      precisionAt10: mean(own.map((row) => row.precision_at_10)),
      precisionAt30: mean(own.map((row) => row.precision_at_30)),
      reviewed: mean(own.map((row) => row.reviewed)),
      medianLatencyMs: settings.batchPipelines.includes(HAIKU) ? null : median(own.map((row) => row.latency_ms)),
      costUsd: mean(own.map((row) => row.cost_usd)),
    };
  };
  const first = resultOf(publishedId, published, publishedReview);
  const second = resultOf(other.id, other.settings, reviewOf(other.settings.criteriaCheck));
  if (!first || !second) return null;
  return isAdaptive(first.review) ? [second, first] : [first, second];
}

// The judge check's table arrives with its own migration, so the page asks whether it exists first.
export async function readJudges(site: Kysely<SiteDatabase>): Promise<Judge[] | null> {
  const { rows } = await sql<{ judge_check: string | null }>`select to_regclass('bench.judge_check')::text as judge_check`.execute(site);
  if (!rows[0]?.judge_check) return null;
  const { rows: judges } = await sql<{ result: unknown }>`select result from bench.judge_check order by judge`.execute(site);
  return judges.length === 0 ? null : judges.map((row) => Judge.parse(row.result));
}

