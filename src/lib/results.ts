import { sql, type Kysely } from "kysely";
import { z } from "zod";
import type { PublishedRun } from "./bench";
import type { SiteDatabase } from "./db";
import { pipelineLabel } from "./pipelines";

export const FAMILIES = new Map<number, { name: string; hard: string }>([
  [1, { name: "Past seat in a time window", hard: "They hold a different job today" }],
  [2, { name: "Evidence only in notes", hard: "Relocation, pay or the next role are never on the profile" }],
  [3, { name: "History with our firm", hard: "Needs the firm's past-search records" }],
  [4, { name: "Stale profile", hard: "Some profiles miss the newest job" }],
  [5, { name: "Title variants", hard: "The same seat is written many ways" }],
  [6, { name: "Company attributes", hard: "Needs company facts the record may lack" }],
]);

const Finding = z.object({ title: z.string().min(1), body: z.string().min(1) });
export type Finding = z.infer<typeof Finding>;

// Only each search's top 100 people are stored.
const STORED_DEPTH = 100;

// Precision in the top R, where R is how many people the brief's answer key holds. With more than
// the 100 people stored it cannot be known, so it is null rather than a guess.
export function rPrecision(top100: number[], answerKey: number[]): number | null {
  if (answerKey.length === 0) throw new Error("R-precision is undefined for an empty answer key");
  if (answerKey.length > STORED_DEPTH) return null;
  const key = new Set(answerKey);
  return top100.slice(0, answerKey.length).filter((id) => key.has(id)).length / answerKey.length;
}

const Share = z.number().min(0).max(1);

// One review of a brief's ranking by the criteria check: how many people it read, and the scores
// of the list it made.
const ReviewScores = z.object({
  reviewed: z.number().int().min(0),
  recallAt100: Share,
  precisionAt10: Share,
  precisionAt30: Share,
  rPrecision: Share.nullable(),
});
export type ReviewScores = z.infer<typeof ReviewScores>;

// Recall of one brief's final list when the criteria check reviews the top `reviewed` people, and
// both reviews of the same order with the same verdicts: fixed reads the first 50 people, adaptive
// reads on until pages stop yielding matches. Either is null when the run did not make it.
const RecallByDepth = z.object({
  points: z.array(z.object({ reviewed: z.number().int().positive(), recall: Share })).min(2),
  fixed: ReviewScores.nullable(),
  adaptive: ReviewScores.nullable(),
});
export type RecallByDepth = z.infer<typeof RecallByDepth>;

export type RunExtras = {
  findings: Finding[] | null;
  recallByDepth: { briefId: string; pipeline: string; recallByDepth: RecallByDepth }[];
  // Each result's R-precision, where the run stored one.
  rPrecision: { briefId: string; pipeline: string; rPrecision: number }[];
  // Pipelines whose model calls went through the batch API, so they have no latency to show.
  batchPipelines: string[];
};

// Reads what later runs save beside the scores. The findings, recall_by_depth and r_precision
// columns arrive with the migrations of the tickets that produce their data, so they are read
// through to_jsonb, where a column that does not exist yet reads as null. The setting is read
// straight from the stored JSON because RunSettings drops keys it does not list.
export async function readRunExtras(site: Kysely<SiteDatabase>, runId: number): Promise<RunExtras> {
  const { rows: runRows } = await sql<{ findings: unknown; batch_pipelines: unknown }>`
    select to_jsonb(run) -> 'findings' as findings, run.settings -> 'batchPipelines' as batch_pipelines
    from bench.run as run
    where run.id = ${runId}
  `.execute(site);
  const run = runRows[0];
  if (!run) throw new Error(`Run ${runId} does not exist`);
  const { rows } = await sql<{ brief_id: string; pipeline: string; recall_by_depth: unknown; r_precision: unknown }>`
    select result.brief_id, result.pipeline, to_jsonb(result) -> 'recall_by_depth' as recall_by_depth,
      to_jsonb(result) -> 'r_precision' as r_precision
    from bench.result as result
    where result.run_id = ${runId}
  `.execute(site);
  return {
    findings: run.findings === null ? null : z.array(Finding).min(1).max(4).parse(run.findings),
    recallByDepth: rows.flatMap((row) =>
      row.recall_by_depth === null
        ? []
        : [{ briefId: row.brief_id, pipeline: row.pipeline, recallByDepth: RecallByDepth.parse(row.recall_by_depth) }],
    ),
    rPrecision: rows.flatMap((row) => {
      const value = Share.nullable().parse(row.r_precision);
      return value === null ? [] : [{ briefId: row.brief_id, pipeline: row.pipeline, rPrecision: value }];
    }),
    batchPipelines: z.array(z.string()).nullable().parse(run.batch_pipelines) ?? [],
  };
}

export type PipelineSummary = {
  pipeline: string;
  label: string;
  recallAt100: number;
  precisionAt10: number;
  precisionAt30: number;
  // Null unless the run stored it for every scored brief.
  rPrecision: number | null;
  // Null for a pipeline run through the batch API: latency comes only from live calls.
  medianLatencyMs: number | null;
  p95LatencyMs: number | null;
  costUsd: number;
  // Which review of the criteria check made a full funnel's list; null for the other pipelines.
  review: "adaptive" | "fixed" | null;
};

export type FamilyRow = {
  family: number;
  name: string;
  hard: string;
  briefs: number;
  cells: { pipeline: string; recallAt100: number; precisionAt10: number }[];
};

export type ReviewDepthView = {
  pipeline: string;
  label: string;
  briefs: number;
  points: { reviewed: number; recall: number }[];
  // Each review's scores averaged over the scored briefs.
  fixed: ReviewScores | null;
  adaptive: ReviewScores | null;
};

// One of the four comparisons fixed in docs/test-plan.md before the test run: the first's score
// minus the second's on each scored brief. Left out, with the reason, when the run lacks a number.
export type Comparison = { title: string; metric: string; question: string } & (
  | { missing: string }
  | {
      differences: { briefId: string; difference: number }[];
      meanDifference: number;
      // Made only for a run of the 30 test briefs, which the t value below is for.
      interval: { low: number; high: number; settled: boolean } | null;
    }
);

export type ResultsView = {
  runId: number;
  finishedAt: Date | null;
  firmPeople: number;
  // How many people every pipeline searched when the run was limited to a sample, else null.
  sampledPeople: number | null;
  set: "test" | "dev";
  briefs: { id: string; family: number; sentence: string; answerKeySize: number }[];
  // The scored briefs whose answer key holds more people than are stored, so have no R-precision.
  keysOverStoredDepth: string[];
  pipelines: PipelineSummary[];
  families: FamilyRow[];
  comparisons: Comparison[];
  reviewDepth: ReviewDepthView | null;
  findings: Finding[] | null;
};

type Result = PublishedRun["results"][number];
type BriefSettings = PublishedRun["settings"]["briefs"][number];

// Every pipeline must have a result for every scored brief: an average over fewer briefs would mislead.
function resultFor(run: PublishedRun, pipeline: string, briefId: string): Result {
  const row = run.results.find((result) => result.briefId === briefId && result.pipeline === pipeline);
  if (!row) throw new Error(`Run ${run.id} has no result for brief ${briefId} in pipeline ${pipeline}`);
  return row;
}

// Turns the published run into what the Results page shows. Only the test briefs are scored when
// the run has any: dev briefs were tuned on, so they would flatter the result. A run of dev briefs
// alone is scored on them, and the page says so.
export function shapeResults(run: PublishedRun, extras: RunExtras): ResultsView {
  const set = run.settings.briefs.some((brief) => brief.set === "test") ? "test" : "dev";
  const scored = run.settings.briefs.filter((brief) => brief.set === set);
  if (scored.length === 0 || run.settings.pipelines.length === 0) {
    throw new Error(`Run ${run.id} has no briefs or no pipelines`);
  }
  const briefs = scored.map((brief) => ({
    id: brief.id,
    family: brief.family,
    sentence: brief.sentence,
    // The answer key belongs to the brief, so every pipeline's result holds the same size.
    answerKeySize: resultFor(run, run.settings.pipelines[0], brief.id).answerKeySize,
  }));
  const keysOverStoredDepth = briefs.filter((brief) => brief.answerKeySize > STORED_DEPTH).map((brief) => brief.id);
  const storedRPrecision = (pipeline: string, briefId: string) =>
    extras.rPrecision.find((row) => row.pipeline === pipeline && row.briefId === briefId)?.rPrecision ?? null;
  for (const row of extras.rPrecision) {
    if (keysOverStoredDepth.includes(row.briefId)) {
      throw new Error(
        `Run ${run.id} has an R-precision for brief ${row.briefId}, whose answer key holds more than the ${STORED_DEPTH} people stored`,
      );
    }
  }

  const depth = reviewDepth(run.id, scored, extras);
  // The swept pipeline's own scores are its adaptive review's when it made one. The test plan has
  // Sonnet check the same first 50 people as Haiku's fixed review.
  const reviewOf = (pipeline: string): PipelineSummary["review"] => {
    if (pipeline === depth?.pipeline) return depth.adaptive ? "adaptive" : depth.fixed ? "fixed" : null;
    return pipeline === "full_funnel_sonnet" ? "fixed" : null;
  };
  const pipelines = run.settings.pipelines.map((pipeline): PipelineSummary => {
    const results = scored.map((brief) => resultFor(run, pipeline, brief.id));
    const latencies = results.map((result) => result.latencyMs);
    const batched = extras.batchPipelines.includes(pipeline);
    const rPrecisions = scored.flatMap((brief) => storedRPrecision(pipeline, brief.id) ?? []);
    return {
      pipeline,
      label: pipelineLabel(pipeline),
      recallAt100: mean(results.map((result) => result.recallAt100)),
      precisionAt10: mean(results.map((result) => result.precisionAt10)),
      precisionAt30: mean(results.map((result) => result.precisionAt30)),
      rPrecision: rPrecisions.length === scored.length ? mean(rPrecisions) : null,
      medianLatencyMs: batched ? null : median(latencies),
      p95LatencyMs: batched ? null : percentile(95, latencies),
      costUsd: mean(results.map((result) => result.costUsd)),
      review: reviewOf(pipeline),
    };
  });

  const ids = scored.map((brief) => brief.id);
  const haiku = new Map(
    extras.recallByDepth.filter((row) => row.pipeline === "full_funnel_haiku").map((row) => [row.briefId, row.recallByDepth]),
  );
  const recallOf = (pipeline: string): Side => ({
    name: pipelineLabel(pipeline),
    score: (briefId) => (run.settings.pipelines.includes(pipeline) ? resultFor(run, pipeline, briefId).recallAt100 : null),
  });
  const haikuReview = (review: "fixed" | "adaptive", metric: "recallAt100" | "rPrecision"): Side => ({
    name: `${pipelineLabel("full_funnel_haiku")}, ${review} review`,
    score: (briefId) => haiku.get(briefId)?.[review]?.[metric] ?? null,
  });
  const recall = "recall in the top 100";
  const comparisons = [
    compare(
      {
        title: `${pipelineLabel("full_funnel_haiku")}, adaptive review, against ${pipelineLabel("funnel")}`,
        metric: recall,
        question: "What checking people one by one with an LLM adds.",
      },
      ids,
      haikuReview("adaptive", "recallAt100"),
      recallOf("funnel"),
    ),
    compare(
      {
        title: `${pipelineLabel("funnel")} against ${pipelineLabel("hybrid")}`,
        metric: recall,
        question: "What breaking the brief into criteria adds. The funnel was tuned on the dev briefs, Hybrid hardly at all.",
      },
      ids,
      recallOf("funnel"),
      recallOf("hybrid"),
    ),
    compare(
      {
        title: `${pipelineLabel("full_funnel_haiku")}: adaptive review against the fixed review of the first 50`,
        metric: "R-precision",
        question: "What reading past the first 50 people adds, with the same order and the same verdicts.",
      },
      ids,
      haikuReview("adaptive", "rPrecision"),
      haikuReview("fixed", "rPrecision"),
    ),
    compare(
      {
        title: `${pipelineLabel("full_funnel_sonnet")} against ${pipelineLabel("full_funnel_haiku")}, on the same first 50 people`,
        metric: "R-precision",
        question: "Whether the dearer model ranks better.",
      },
      ids,
      { name: pipelineLabel("full_funnel_sonnet"), score: (briefId) => storedRPrecision("full_funnel_sonnet", briefId) },
      haikuReview("fixed", "rPrecision"),
    ),
  ];

  return {
    runId: run.id,
    finishedAt: run.finishedAt,
    firmPeople: run.settings.firm.people,
    sampledPeople: run.settings.people?.length ?? null,
    set,
    briefs,
    keysOverStoredDepth,
    pipelines,
    families: familyRows(run, scored),
    comparisons,
    reviewDepth: depth,
    findings: extras.findings,
  };
}

// The t value that leaves 0.625% in each tail with 29 degrees of freedom, for a 98.75% interval
// over 30 paired briefs, so that four intervals hold together at 95%. scipy 1.14's
// t.ppf(0.99375, 29) gives 2.66320; a one-tailed table for 29 df has 0.00630 at 2.66, 0.00615 at 2.67.
const T_98_75_29_DF = 2.6632;
const INTERVAL_BRIEFS = 30;

type Side = { name: string; score: (briefId: string) => number | null };

function compare(about: { title: string; metric: string; question: string }, briefIds: string[], first: Side, second: Side): Comparison {
  const differences = [];
  for (const briefId of briefIds) {
    const a = first.score(briefId);
    const b = second.score(briefId);
    if (a === null || b === null) {
      return { ...about, missing: `The run stores no ${about.metric} for ${(a === null ? first : second).name} on brief ${briefId}.` };
    }
    differences.push({ briefId, difference: a - b });
  }
  const values = differences.map((row) => row.difference);
  const meanDifference = mean(values);
  if (values.length !== INTERVAL_BRIEFS) return { ...about, differences, meanDifference, interval: null };
  const sd = Math.sqrt(values.reduce((sum, value) => sum + (value - meanDifference) ** 2, 0) / (values.length - 1));
  const half = (T_98_75_29_DF * sd) / Math.sqrt(values.length);
  const [low, high] = [meanDifference - half, meanDifference + half];
  return { ...about, differences, meanDifference, interval: { low, high, settled: low > 0 || high < 0 } };
}

// One row per family of brief, in family order, with each pipeline's average over its briefs.
function familyRows(run: PublishedRun, scored: BriefSettings[]): FamilyRow[] {
  const families = [...new Set(scored.map((brief) => brief.family))].toSorted((a, b) => a - b);
  return families.map((family) => {
    const known = FAMILIES.get(family);
    if (!known) throw new Error(`Brief family ${family} has no name`);
    const briefs = scored.filter((brief) => brief.family === family);
    const cells = run.settings.pipelines.map((pipeline) => {
      const results = briefs.map((brief) => resultFor(run, pipeline, brief.id));
      return {
        pipeline,
        recallAt100: mean(results.map((result) => result.recallAt100)),
        precisionAt10: mean(results.map((result) => result.precisionAt10)),
      };
    });
    return { family, ...known, briefs: briefs.length, cells };
  });
}

// Averages recall at each review depth, and each review's scores, over the scored briefs of the
// one pipeline that has the sweep. Stored data that covers only some briefs, or differs in its
// depths, is an error to fix in the run, not something to average over.
function reviewDepth(runId: number, scored: BriefSettings[], extras: RunExtras): ReviewDepthView | null {
  const ids = new Set(scored.map((brief) => brief.id));
  const sweeps = extras.recallByDepth.filter((row) => ids.has(row.briefId));
  if (sweeps.length === 0) return null;

  const pipelines = [...new Set(sweeps.map((row) => row.pipeline))];
  if (pipelines.length > 1) {
    throw new Error(`Run ${runId} has recall by review depth for ${pipelines.join(", ")}; the page shows one pipeline`);
  }
  if (sweeps.length !== scored.length) {
    throw new Error(
      `Run ${runId} has recall by review depth for ${sweeps.length} of its ${scored.length} scored briefs`,
    );
  }
  const depths = sweeps[0].recallByDepth.points.map((point) => point.reviewed);
  const sameDepths = sweeps.every((row) => {
    const reviewed = row.recallByDepth.points.map((point) => point.reviewed);
    return reviewed.length === depths.length && reviewed.every((value, i) => value === depths[i]);
  });
  if (!sameDepths) throw new Error(`Run ${runId} reviewed different depths on different briefs`);

  const averaged = (review: "fixed" | "adaptive"): ReviewScores | null => {
    const stored = sweeps.flatMap((row) => row.recallByDepth[review] ?? []);
    if (stored.length === 0) return null;
    if (stored.length !== sweeps.length) throw new Error(`Run ${runId} has the ${review} review's scores for some briefs only`);
    const rPrecisions = stored.flatMap((scores) => scores.rPrecision ?? []);
    return {
      reviewed: mean(stored.map((scores) => scores.reviewed)),
      recallAt100: mean(stored.map((scores) => scores.recallAt100)),
      precisionAt10: mean(stored.map((scores) => scores.precisionAt10)),
      precisionAt30: mean(stored.map((scores) => scores.precisionAt30)),
      rPrecision: rPrecisions.length === stored.length ? mean(rPrecisions) : null,
    };
  };

  const points = depths.map((reviewed, i) => ({
    reviewed,
    recall: mean(sweeps.map((row) => row.recallByDepth.points[i].recall)),
  }));
  return {
    pipeline: pipelines[0],
    label: pipelineLabel(pipelines[0]),
    briefs: sweeps.length,
    points: points.toSorted((a, b) => a.reviewed - b.reviewed),
    fixed: averaged("fixed"),
    adaptive: averaged("adaptive"),
  };
}

export const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

export function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Nearest rank: the smallest value at or above p% of the values.
function percentile(p: number, values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

// A share above 0% never shows as 0%, and one below 100% never as 100%.
export function formatPercent(share: number): string {
  const percent = Math.round(share * 100);
  if (percent === 0 && share > 0) return "<1%";
  if (percent === 100 && share < 1) return ">99%";
  return `${percent}%`;
}
