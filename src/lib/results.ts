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

// Recall of one brief's final list when the criteria check reviews the top `reviewed` people, and
// how many people adaptive mode reviewed on that brief before it stopped.
const RecallByDepth = z.object({
  points: z.array(z.object({ reviewed: z.number().int().positive(), recall: z.number().min(0).max(1) })).min(2),
  adaptiveReviewed: z.number().positive().nullable(),
});
export type RecallByDepth = z.infer<typeof RecallByDepth>;

export type RunExtras = {
  findings: Finding[] | null;
  recallByDepth: { briefId: string; pipeline: string; recallByDepth: RecallByDepth }[];
  // The two pipelines that differ only in the model running the criteria check, or null.
  modelComparison: [string, string] | null;
  // Pipelines whose model calls went through the batch API, so they have no latency to show.
  batchPipelines: string[];
};

// Reads what later runs save beside the scores. The findings and recall_by_depth columns arrive
// with the migrations of the tickets that produce their data, so they are read through to_jsonb,
// where a column that does not exist yet reads as null. The two settings are read straight from
// the stored JSON because RunSettings drops keys it does not list.
export async function readRunExtras(site: Kysely<SiteDatabase>, runId: number): Promise<RunExtras> {
  const { rows: runRows } = await sql<{ findings: unknown; model_comparison: unknown; batch_pipelines: unknown }>`
    select to_jsonb(run) -> 'findings' as findings,
      run.settings -> 'modelComparison' as model_comparison,
      run.settings -> 'batchPipelines' as batch_pipelines
    from bench.run as run
    where run.id = ${runId}
  `.execute(site);
  const run = runRows[0];
  if (!run) throw new Error(`Run ${runId} does not exist`);
  const { rows } = await sql<{ brief_id: string; pipeline: string; recall_by_depth: unknown }>`
    select result.brief_id, result.pipeline, to_jsonb(result) -> 'recall_by_depth' as recall_by_depth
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
    modelComparison: z.tuple([z.string(), z.string()]).nullable().parse(run.model_comparison),
    batchPipelines: z.array(z.string()).nullable().parse(run.batch_pipelines) ?? [],
  };
}

export type PipelineSummary = {
  pipeline: string;
  label: string;
  recallAt100: number;
  precisionAt10: number;
  precisionAt30: number;
  // Null for a pipeline run through the batch API: latency comes only from live calls.
  medianLatencyMs: number | null;
  p95LatencyMs: number | null;
  costUsd: number;
};

export type FamilyRow = {
  family: number;
  name: string;
  hard: string;
  briefs: number;
  cells: { pipeline: string; recallAt100: number; precisionAt10: number }[];
};

export type ReviewDepthView = {
  label: string;
  briefs: number;
  points: { reviewed: number; recall: number }[];
  adaptiveReviewed: number | null;
};

export type ResultsView = {
  runId: number;
  finishedAt: Date | null;
  firmPeople: number;
  // How many people every pipeline searched when the run was limited to a sample, else null.
  sampledPeople: number | null;
  set: "test" | "dev";
  briefs: { id: string; family: number; sentence: string; answerKeySize: number }[];
  pipelines: PipelineSummary[];
  families: FamilyRow[];
  comparison: [PipelineSummary, PipelineSummary] | null;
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
  const pipelines = run.settings.pipelines.map((pipeline) =>
    summarizePipeline(
      pipeline,
      scored.map((brief) => resultFor(run, pipeline, brief.id)),
      extras.batchPipelines.includes(pipeline),
    ),
  );
  // A run limited to some pipelines may lack one of the pair its settings name, and then shows no
  // comparison.
  const first = pipelines.find((summary) => summary.pipeline === extras.modelComparison?.[0]);
  const second = pipelines.find((summary) => summary.pipeline === extras.modelComparison?.[1]);

  return {
    runId: run.id,
    finishedAt: run.finishedAt,
    firmPeople: run.settings.firm.people,
    sampledPeople: run.settings.people?.length ?? null,
    set,
    briefs: scored.map((brief) => ({
      id: brief.id,
      family: brief.family,
      sentence: brief.sentence,
      // The answer key belongs to the brief, so every pipeline's result holds the same size.
      answerKeySize: resultFor(run, run.settings.pipelines[0], brief.id).answerKeySize,
    })),
    pipelines,
    families: familyRows(run, scored),
    comparison: first && second && first !== second ? [first, second] : null,
    reviewDepth: reviewDepth(run.id, scored, extras),
    findings: extras.findings,
  };
}

function summarizePipeline(pipeline: string, results: Result[], batched: boolean): PipelineSummary {
  const latencies = results.map((result) => result.latencyMs);
  return {
    pipeline,
    label: pipelineLabel(pipeline),
    recallAt100: mean(results.map((result) => result.recallAt100)),
    precisionAt10: mean(results.map((result) => result.precisionAt10)),
    precisionAt30: mean(results.map((result) => result.precisionAt30)),
    medianLatencyMs: batched ? null : median(latencies),
    p95LatencyMs: batched ? null : percentile(95, latencies),
    costUsd: mean(results.map((result) => result.costUsd)),
  };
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

// Averages recall at each review depth over the scored briefs of the one pipeline that has the
// sweep. Stored data that covers only some briefs, or differs in its depths, is an error to fix in
// the run, not something to average over.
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
  const adaptive = sweeps.map((row) => row.recallByDepth.adaptiveReviewed).filter((value) => value !== null);
  if (adaptive.length !== 0 && adaptive.length !== sweeps.length) {
    throw new Error(`Run ${runId} has the adaptive stopping point for some briefs only`);
  }

  const points = depths.map((reviewed, i) => ({
    reviewed,
    recall: mean(sweeps.map((row) => row.recallByDepth.points[i].recall)),
  }));
  return {
    label: pipelineLabel(pipelines[0]),
    briefs: sweeps.length,
    points: points.toSorted((a, b) => a.reviewed - b.reviewed),
    adaptiveReviewed: adaptive.length === 0 ? null : mean(adaptive),
  };
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function median(values: number[]): number {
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

const usdFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumSignificantDigits: 2,
});
export const formatUsd = (amount: number) => (amount === 0 ? "$0" : usdFormat.format(amount));

export function formatLatency(ms: number | null): string {
  if (ms === null) return "Not measured";
  return ms < 1_000 ? `${Math.round(ms)} ms` : `${(ms / 1_000).toFixed(1)} s`;
}
