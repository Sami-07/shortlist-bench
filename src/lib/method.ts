import { sql, type Kysely } from "kysely";
import { z } from "zod";
import { factAgreement } from "./criteria-truth";
import type { SiteDatabase } from "./db";
import { CHECK_DEPTH } from "./full-funnel";
import { readJudgeChecks, type StoredJudge } from "./judge-score";
import { pipelineLabel } from "./pipelines";
import { mean, median } from "./results";
import { CriteriaTruth, SearchDetail } from "./search-detail";

// What the Method page reads from the database, through the site's login: the criteria check's
// agreement with the hidden facts in the published run, fixed against adaptive review in that same
// run, and the judge check. Each is null or empty until its data exists, and the page then leaves
// its section out.

export type CheckAgreement = { label: string; agree: number; scored: number; falsePass: number; falseFail: number };

type Scores = { recallAt100: number; precisionAt10: number; precisionAt30: number; rPrecision: number; reviewed: number };

// Both reviews of the Haiku full funnel in the published run, replayed over the same verdicts in
// the same order: fixed is its first people, adaptive reads on until matches run out. The run's own
// row is adaptive review. Adaptive latency is null unless it was measured on live calls. sweep is
// the checks past the fixed review, with their total over all briefs, when the run saved it.
export type ReviewComparison = {
  fixed: Scores;
  adaptive: Scores & { medianLatencyMs: number | null };
  sweep: { depth: number; api: "batch" | "live"; costUsd: number } | null;
};

export type MethodRun = {
  runId: number;
  set: "test" | "dev";
  briefs: number;
  batchPipelines: string[];
  agreement: CheckAgreement[];
  reviews: ReviewComparison | null;
};

export type MethodData = { run: MethodRun | null; judges: StoredJudge[]; failed: boolean };

const RunSettings = z.object({
  briefs: z.array(z.object({ id: z.string(), set: z.enum(["dev", "test"]) })),
  batchPipelines: z.array(z.string()).default([]),
  reviewSweep: z.object({ depth: z.number(), api: z.enum(["batch", "live"]), costUsd: z.number() }).optional(),
});

// The part of a result's recall_by_depth the page reads.
const ReviewScores = z.object({
  reviewed: z.number(),
  recallAt100: z.number(),
  precisionAt10: z.number(),
  precisionAt30: z.number(),
  rPrecision: z.number(),
});
const Replays = z.object({ fixed: ReviewScores.nullable().default(null), adaptive: ReviewScores.nullable().default(null) });

const HAIKU = "full_funnel_haiku";

// Most of the Method page is fixed text, so a failure here is logged and reported rather than
// thrown: the page then says the stored results could not be loaded.
export async function loadMethodData(site: () => Kysely<SiteDatabase>): Promise<MethodData> {
  try {
    const database = site();
    const [run, judges] = await Promise.all([readMethodRun(database), readJudgeChecks(database)]);
    return { run, judges, failed: false };
  } catch (error) {
    console.error("The Method page could not load its stored results:", error);
    return { run: null, judges: [], failed: true };
  }
}

export async function readMethodRun(site: Kysely<SiteDatabase>): Promise<MethodRun | null> {
  const published = await site.selectFrom("bench.run").select(["id", "settings"]).where("published", "=", true).executeTakeFirst();
  if (!published) return null;
  const settings = RunSettings.parse(published.settings);
  // Scored as the Results page scores a run: its test briefs, or its dev briefs when it has none.
  const set = settings.briefs.some((brief) => brief.set === "test") ? "test" : "dev";
  const scored = settings.briefs.filter((brief) => brief.set === set).map((brief) => brief.id);

  const judged = scored.length === 0 ? [] : await site
    .selectFrom("bench.result")
    .select(["pipeline", "detail", "criteria_truth"])
    .where("run_id", "=", published.id)
    .where("brief_id", "in", scored)
    .where("criteria_truth", "is not", null)
    .orderBy("pipeline")
    .execute();
  const totals = new Map<string, CheckAgreement>();
  for (const row of judged) {
    const total = totals.get(row.pipeline) ?? { label: pipelineLabel(row.pipeline), agree: 0, scored: 0, falsePass: 0, falseFail: 0 };
    // Over the first people of each brief, which every full funnel checked in the same order, so
    // Haiku's adaptive review is compared with Sonnet's on the same people.
    const detail = SearchDetail.parse(row.detail);
    const firstChecked = { ...detail, checked: detail.checked.slice(0, CHECK_DEPTH) };
    for (const field of factAgreement(firstChecked, CriteriaTruth.parse(row.criteria_truth))) {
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
    reviews: scored.length > 0 ? await readReviews(site, published.id, settings, scored) : null,
  };
}

// Null for a run that saved no replays. A run that saved them for some scored briefs and not others
// is an error, not a run without the comparison. recall_by_depth is read through to_jsonb, as the
// Results page reads it, so on a database from before its column it reads as null.
async function readReviews(
  site: Kysely<SiteDatabase>,
  runId: number,
  settings: z.infer<typeof RunSettings>,
  briefIds: string[],
): Promise<ReviewComparison | null> {
  const rows = await site
    .selectFrom("bench.result as result")
    .select(["latency_ms", sql<unknown>`to_jsonb(result) -> 'recall_by_depth'`.as("recall_by_depth")])
    .where("run_id", "=", runId)
    .where("pipeline", "=", HAIKU)
    .where("brief_id", "in", briefIds)
    .execute();
  const replays = rows.map((row) => Replays.parse(row.recall_by_depth ?? {}));
  const fixed = replays.map((replay) => replay.fixed).filter((scores) => scores !== null);
  const adaptive = replays.map((replay) => replay.adaptive).filter((scores) => scores !== null);
  if (fixed.length === 0 && adaptive.length === 0) return null;
  if (fixed.length !== briefIds.length || adaptive.length !== briefIds.length) {
    throw new Error(`Run ${runId} saved the fixed and adaptive replays on only some of its ${briefIds.length} scored briefs`);
  }
  const average = (scores: Scores[]): Scores => ({
    recallAt100: mean(scores.map((score) => score.recallAt100)),
    precisionAt10: mean(scores.map((score) => score.precisionAt10)),
    precisionAt30: mean(scores.map((score) => score.precisionAt30)),
    rPrecision: mean(scores.map((score) => score.rPrecision)),
    reviewed: mean(scores.map((score) => score.reviewed)),
  });
  const measured = !settings.batchPipelines.includes(HAIKU) && settings.reviewSweep?.api !== "batch";
  return {
    fixed: average(fixed),
    adaptive: { ...average(adaptive), medianLatencyMs: measured ? median(rows.map((row) => row.latency_ms)) : null },
    sweep: settings.reviewSweep ?? null,
  };
}
