import { sql, type Kysely } from "kysely";
import { z } from "zod";
import { factAgreement } from "./criteria-truth";
import type { SiteDatabase } from "./db";
import { readJudgeChecks, type StoredJudge } from "./judge-score";
import { pipelineLabel } from "./pipelines";
import { mean, median } from "./results";
import { CriteriaTruth, SearchDetail } from "./search-detail";

// What the Method page reads from the database, through the site's login: the criteria check's
// agreement with the hidden facts in the published run, fixed against adaptive review in that same
// run, and the judge check. Each is null or empty until its data exists, and the page then leaves
// its section out.

export type CheckAgreement = { label: string; agree: number; scored: number; falsePass: number; falseFail: number };

type Scores = { recallAt100: number; precisionAt10: number; precisionAt30: number; reviewed: number };

// Both from the published run. Fixed is the Haiku full funnel's own row, checked live. Adaptive is
// adaptive review replayed over the same verdicts and the batch sweep's checks of people past them.
export type ReviewComparison = {
  fixed: Scores & { medianLatencyMs: number | null; costUsd: number };
  adaptive: Scores;
  sweep: { depth: number; costUsd: number };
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
  // Saved by a run whose Haiku full funnel was also checked past its fixed review, by batch.
  reviewSweep: z.object({ depth: z.number(), api: z.literal("batch"), costUsd: z.number() }).optional(),
});

// The part of a result's recall_by_depth the page reads.
const AdaptiveReplay = z.object({
  adaptive: z.object({ reviewed: z.number(), recallAt100: z.number(), precisionAt10: z.number(), precisionAt30: z.number() }).nullable().default(null),
});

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
    reviews: settings.reviewSweep && scored.length > 0 ? await readReviews(site, published.id, settings.reviewSweep, settings.batchPipelines, scored) : null,
  };
}

// A run that saved a sweep must have the adaptive replay on every scored brief: one that lacks it
// is an error, not a run without the comparison. recall_by_depth is read through to_jsonb, as the
// Results page reads it, so on a database from before its column it reads as null.
async function readReviews(
  site: Kysely<SiteDatabase>,
  runId: number,
  sweep: { depth: number; costUsd: number },
  batchPipelines: string[],
  briefIds: string[],
): Promise<ReviewComparison> {
  const rows = await site
    .selectFrom("bench.result as result")
    .select([
      "recall_at_100",
      "precision_at_10",
      "precision_at_30",
      "latency_ms",
      "cost_usd",
      sql<number | null>`jsonb_array_length(result.detail -> 'checked')`.as("reviewed"),
      sql<unknown>`to_jsonb(result) -> 'recall_by_depth'`.as("recall_by_depth"),
    ])
    .where("run_id", "=", runId)
    .where("pipeline", "=", HAIKU)
    .where("brief_id", "in", briefIds)
    .execute();
  const adaptive = rows
    .map((row) => (row.recall_by_depth === null ? null : AdaptiveReplay.parse(row.recall_by_depth).adaptive))
    .filter((replay) => replay !== null);
  if (rows.length !== briefIds.length || adaptive.length !== briefIds.length) {
    throw new Error(`Run ${runId} saved a review sweep but lacks the adaptive replay on some of its ${briefIds.length} scored briefs`);
  }
  return {
    fixed: {
      recallAt100: mean(rows.map((row) => row.recall_at_100)),
      precisionAt10: mean(rows.map((row) => row.precision_at_10)),
      precisionAt30: mean(rows.map((row) => row.precision_at_30)),
      reviewed: mean(rows.map((row) => row.reviewed ?? 0)),
      medianLatencyMs: batchPipelines.includes(HAIKU) ? null : median(rows.map((row) => row.latency_ms)),
      costUsd: mean(rows.map((row) => row.cost_usd)),
    },
    adaptive: {
      recallAt100: mean(adaptive.map((replay) => replay.recallAt100)),
      precisionAt10: mean(adaptive.map((replay) => replay.precisionAt10)),
      precisionAt30: mean(adaptive.map((replay) => replay.precisionAt30)),
      reviewed: mean(adaptive.map((replay) => replay.reviewed)),
    },
    sweep: { depth: sweep.depth, costUsd: sweep.costUsd },
  };
}
