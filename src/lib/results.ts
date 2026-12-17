import { sql, type Kysely } from "kysely";
import { z } from "zod";
import type { PublishedRun } from "./bench";
import type { SiteDatabase } from "./db";
import { JEV_MODEL } from "./jev";
import { signTest } from "./judge-score";
import { pipelineLabel } from "./pipelines";

export const FAMILIES = new Map<number, { name: string; hard: string }>([
  [1, { name: "A past job in a time window", hard: "They hold a different job today" }],
  [2, { name: "Facts only in notes", hard: "Moving, pay or the next job wanted are never on the profile" }],
  [3, { name: "History with our firm", hard: "Needs the firm's records of past searches" }],
  [4, { name: "Out-of-date profiles", hard: "Some profiles miss the newest job" }],
  [5, { name: "Titles written many ways", hard: "Head of Engineering and VP Engineering can be the same job" }],
  [6, { name: "Company details", hard: "Needs company facts the records may lack" }],
]);

// What a person writes about the run after reading it, stored with it before it is published.
const Finding = z.strictObject({ title: z.string().trim().min(1), body: z.string().trim().min(1) });
export type Finding = z.infer<typeof Finding>;
export const Findings = z.array(Finding).min(1).max(4);

const count = z.number().int().min(0);
// Over every scored search, everyone a full funnel's check read, past the first 100 too, as
// pnpm bench:publish counts it from the answer keys (docs/benchmark.md): those it accepted, by
// passing every must-have, those of them not in the answer key, and the answer-key people it read
// and did not accept.
export const AcceptedTotals = z.strictObject({
  searches: count,
  searchesNoneWrong: count,
  accepted: count,
  acceptedWrongly: count,
  rightRead: count,
  rightTurnedDown: count,
  // The share of accepted people who were right, worked out search by search and then averaged, over
  // the searches that accepted anyone. Absent from a run published before it was counted.
  averageRightShare: z.number().min(0).max(1).nullable().optional(),
});
export type AcceptedTotals = z.infer<typeof AcceptedTotals>;
// Why one full funnel's check accepted the wrong people, written by hand from reading the run: what
// went wrong, and for how many people. The counts add up to its wrong total.
const text = z.string().trim().min(1);
export const AcceptedReasons = z.strictObject({
  pipeline: z.string(),
  reasons: z.array(z.strictObject({ what: text, people: z.number().int().positive() })).min(1),
});
export type AcceptedReasons = z.infer<typeof AcceptedReasons>;
// For each full funnel, how many scored searches it read and which of them it did not read into
// exactly the right must-haves (readExactly in src/lib/bench.ts), saved when the run is published.
export const Reading = z.record(z.string(), z.strictObject({ searches: count, misread: z.array(z.string()) }));
export type Reading = z.infer<typeof Reading>;
// Saved by pnpm jev --store (docs/jev-check.md): Jev 1.16's check of the people one full funnel's
// check read, with that full funnel's criteria, counted like that full funnel's totals, and how many
// it accepted wrongly in each search. It is no search method of its own.
export const JevOnRun = z.strictObject({ pipeline: z.string(), totals: AcceptedTotals, wrongBySearch: z.record(z.string(), count) });
export type JevOnRun = z.infer<typeof JevOnRun>;
// Saved in the run's settings when it is published.
export const Accepted = z.object({ totals: z.record(z.string(), AcceptedTotals), reasons: AcceptedReasons.nullable() });
// The file pnpm bench:publish --findings reads: the findings alone, or with the reasons too.
export const FindingsFile = z.union([Findings, z.strictObject({ findings: Findings, wronglyAccepted: AcceptedReasons })]);

// Only each search's top 100 people are stored.
export const STORED_DEPTH = 100;

// Precision in the top R, where R is how many people the brief's answer key holds. Only the first
// knownDepth places of the ranking are known: a search's stored top 100, or more for a full funnel,
// which keeps its whole order (Infinity once that order is the whole pool). With R past them it
// cannot be known, so it is null rather than a guess.
export function rPrecision(ranking: number[], answerKey: number[], knownDepth: number = STORED_DEPTH): number | null {
  if (answerKey.length === 0) throw new Error("R-precision is undefined for an empty answer key");
  if (answerKey.length > knownDepth) return null;
  const key = new Set(answerKey);
  return ranking.slice(0, answerKey.length).filter((id) => key.has(id)).length / answerKey.length;
}

const Share = z.number().min(0).max(1);

// One review of a brief's ranking by the criteria check: how many people it read, the scores of
// the list it made, and what its search cost at live prices, retrieval and the checks of the people
// it read. That cost is null when the run did not keep which person each check's call was about.
export const ReviewScores = z.object({
  reviewed: z.number().int().min(0),
  recallAt100: Share,
  precisionAt10: Share,
  precisionAt30: Share,
  rPrecision: Share.nullable(),
  costUsd: z.number().min(0).nullable().default(null),
});
export type ReviewScores = z.infer<typeof ReviewScores>;

// One review averaged over briefs. R-precision and cost are null unless every brief has one.
function averageReviews(scores: ReviewScores[]): ReviewScores {
  const rPrecisions = scores.flatMap((score) => score.rPrecision ?? []);
  const costs = scores.flatMap((score) => score.costUsd ?? []);
  return {
    reviewed: mean(scores.map((score) => score.reviewed)),
    recallAt100: mean(scores.map((score) => score.recallAt100)),
    precisionAt10: mean(scores.map((score) => score.precisionAt10)),
    precisionAt30: mean(scores.map((score) => score.precisionAt30)),
    rPrecision: rPrecisions.length === scores.length ? mean(rPrecisions) : null,
    costUsd: costs.length === scores.length ? mean(costs) : null,
  };
}

// A criteria check's verdicts on the people it read whose truth is known, how many agree with the
// hidden facts, and the two ways the rest are wrong.
const Agreement = z.object({ agree: z.number().int().min(0), scored: z.number().int().min(0), falsePass: z.number().int().min(0), falseFail: z.number().int().min(0) });
export type Agreement = z.infer<typeof Agreement>;
// Each full funnel's agreement on each brief, by pipeline and then brief id, over the same first
// people for both models, which pnpm bench:complete saves in a run's settings.
export const ModelAgreement = z.record(z.string(), z.record(z.string(), Agreement));

// Recall of one brief's final list when the criteria check reviews the top `reviewed` people, and
// both reviews of the same order with the same verdicts: fixed reads the first 50 people, adaptive
// reads on until pages stop yielding matches. Either is null when the run did not make it; runs
// saved before both were kept have neither, and their points are shown alone.
const RecallByDepth = z.object({
  points: z.array(z.object({ reviewed: z.number().int().positive(), recall: Share })).min(2),
  fixed: ReviewScores.nullable().default(null),
  adaptive: ReviewScores.nullable().default(null),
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

// Reads what later runs save beside the scores: the findings, the review-depth sweep (migration
// 0013) and R-precision (0016), and which pipelines ran by batch. A run saved before any of them
// holds nulls there, or no such setting, and the page shows what it has.
export async function readRunExtras(site: Kysely<SiteDatabase>, runId: number): Promise<RunExtras> {
  const run = await site
    .selectFrom("bench.run")
    .select(["findings", sql<unknown>`settings->'batchPipelines'`.as("batch_pipelines")])
    .where("id", "=", runId)
    .executeTakeFirst();
  if (!run) throw new Error(`Run ${runId} does not exist`);
  const rows = await site
    .selectFrom("bench.result")
    .select(["brief_id", "pipeline", "recall_by_depth", "r_precision"])
    .where("run_id", "=", runId)
    .execute();
  return {
    findings: run.findings === null ? null : Findings.parse(run.findings),
    recallByDepth: rows.flatMap((row) =>
      row.recall_by_depth === null
        ? []
        : [{ briefId: row.brief_id, pipeline: row.pipeline, recallByDepth: RecallByDepth.parse(row.recall_by_depth) }],
    ),
    rPrecision: rows.flatMap((row) => (row.r_precision === null ? [] : [{ briefId: row.brief_id, pipeline: row.pipeline, rPrecision: Share.parse(row.r_precision) }])),
    batchPipelines: z.array(z.string()).nullable().parse(run.batch_pipelines) ?? [],
  };
}

export type PipelineSummary = {
  pipeline: string;
  label: string;
  recallAt100: number;
  precisionAt10: number;
  // Null unless the run stored it for every scored brief.
  rPrecision: number | null;
  // Null for a pipeline run through the batch API: latency comes only from live calls.
  medianLatencyMs: number | null;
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
// id names what the comparison asks, for a page that quotes one: what the criteria check adds, what
// splitting the brief into criteria adds, what reading past the first 50 adds, and which checker is better.
type About = { id: "check" | "criteria" | "depth" | "checker"; title: string; metric: string; question: string };
export type Comparison = About & (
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
  // How many DeepSeek full funnel searches ran at once, after every other search, or null when the
  // run did not run them so.
  deepseekAtOnce: number | null;
  families: FamilyRow[];
  comparisons: Comparison[];
  reviewDepth: ReviewDepthView | null;
  // Over the scored briefs: how many people truly match, how many of them were in the order the Haiku
  // full funnel's adaptive review could reach, its first `depth`, and how many it found in its top
  // 100. Null when the run did not save who was in reach, or its review was not adaptive.
  reach: { label: string; depth: number; right: number; inReach: number; found: number } | null;
  findings: Finding[] | null;
  // How many people one full funnel's check accepted wrongly, and why. checks holds every full
  // funnel's totals, then Jev's when the run saved it, each with the model that checked (its API
  // id, or the method's name when the run did not save it); jevWrongInMisread is how many of Jev's
  // wrong accepts were in searches whose sentence the full funnel it followed misread, null when
  // the run did not save which. Null unless the run was published with the reasons.
  accepted: {
    pipeline: string;
    label: string;
    totals: AcceptedTotals;
    reasons: AcceptedReasons["reasons"];
    checks: { model: string; totals: AcceptedTotals }[];
    jevWrongInMisread: number | null;
  } | null;
  // How many scored searches each full funnel read into exactly the right must-haves, with the
  // sentences it misread, and, for two of them, the sign test over the searches only one misread.
  // Null unless the run was published with it.
  reading: { methods: { label: string; searches: number; misread: string[] }[]; pValue: number | null } | null;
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

  const depth = reviewDepth(run.id, scored, extras);
  const check = run.settings.criteriaCheck;
  const adaptive = check?.pageSize !== undefined && check.pageSize < check.depth;
  // The swept pipeline's own scores are its adaptive review's when it made one. Sonnet checks the
  // same first 50 people as Haiku's fixed review; DeepSeek reviews live as the run says.
  const reviewOf = (pipeline: string): PipelineSummary["review"] => {
    if (pipeline === depth?.pipeline) return depth.adaptive ? "adaptive" : depth.fixed ? "fixed" : null;
    if (pipeline === "full_funnel_deepseek") return adaptive ? "adaptive" : "fixed";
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
      rPrecision: rPrecisions.length === scored.length ? mean(rPrecisions) : null,
      medianLatencyMs: batched ? null : median(latencies),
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
    name: `${pipelineLabel("full_funnel_haiku")}, ${review === "adaptive" ? "reading until people stop fitting" : "checking only the first 50"}`,
    score: (briefId) => haiku.get(briefId)?.[review]?.[metric] ?? null,
  });
  const recall = "right people found";
  const comparisons = [
    compare(
      {
        id: "check",
        title: `${pipelineLabel("full_funnel_haiku")} against ${pipelineLabel("funnel")}`,
        metric: recall,
        question: "What the AI check adds.",
      },
      ids,
      haikuReview("adaptive", "recallAt100"),
      recallOf("funnel"),
    ),
    compare(
      {
        id: "criteria",
        title: `${pipelineLabel("funnel")} against ${pipelineLabel("hybrid")}`,
        metric: recall,
        question: "What splitting the search into criteria adds. Criteria search was tuned on the practice searches, Hybrid search hardly at all.",
      },
      ids,
      recallOf("funnel"),
      recallOf("hybrid"),
    ),
    compare(
      {
        id: "depth",
        title: `${pipelineLabel("full_funnel_haiku")}: reading until people stop fitting, against checking only the first 50`,
        metric: "right people at the top",
        question: "What reading past the first 50 people adds, with the same order and the same AI answers.",
      },
      ids,
      haikuReview("adaptive", "rPrecision"),
      haikuReview("fixed", "rPrecision"),
    ),
  ];
  // Each full funnel's own row is its adaptive review's in a run that reviewed adaptively. A run
  // made before the DeepSeek full funnel, or without it, says this comparison was not run.
  const checkers: About = {
    id: "checker",
    title: `${pipelineLabel("full_funnel_deepseek")} against ${pipelineLabel("full_funnel_haiku")}`,
    metric: "right people at the top",
    question:
      "Whether DeepSeek V4.1 Flash checks people better than Claude Haiku 5.5. " +
      "The checker is not the only difference: each splits the search into criteria itself, and the same sentence can be read differently each time, so the two can check different criteria for the same search. " +
      "DeepSeek V4.1 Flash also wrote the recruiter notes the checkers read, so it may find its own wording easier; who truly fits comes from the hidden facts, not the notes.",
  };
  const rPrecisionOf = (pipeline: string): Side => ({ name: pipelineLabel(pipeline), score: (briefId) => storedRPrecision(pipeline, briefId) });
  comparisons.push(
    !run.settings.pipelines.includes("full_funnel_deepseek")
      ? { ...checkers, missing: `This run has no ${pipelineLabel("full_funnel_deepseek")}, so this comparison was not run.` }
      : !adaptive
        ? { ...checkers, missing: "This run's AI checks did not read until people stopped fitting, so this comparison was not run." }
        : compare(checkers, ids, rPrecisionOf("full_funnel_deepseek"), rPrecisionOf("full_funnel_haiku")),
  );

  return {
    runId: run.id,
    finishedAt: run.finishedAt,
    firmPeople: run.settings.firm.people,
    sampledPeople: run.settings.people?.length ?? null,
    set,
    briefs,
    keysOverStoredDepth,
    pipelines,
    deepseekAtOnce: run.settings.deepseekAtOnce ?? null,
    families: familyRows(run, scored),
    comparisons,
    reviewDepth: depth,
    reach: reachOf(run, briefs),
    findings: extras.findings,
    accepted: acceptedOf(run),
    reading: readingOf(run),
  };
}

function readingOf(run: PublishedRun): ResultsView["reading"] {
  const saved = run.settings.reading;
  if (!saved) return null;
  const sentence = (id: string) => run.settings.briefs.find((brief) => brief.id === id)?.sentence ?? id;
  const entries = run.settings.pipelines.flatMap((pipeline) => {
    const one = saved[pipeline];
    return one ? [{ pipeline, ...one }] : [];
  });
  if (entries.length === 0) return null;
  const [first, second] = entries;
  const onlyMisread = (a: { misread: string[] }, b: { misread: string[] }) => a.misread.filter((id) => !b.misread.includes(id)).length;
  return {
    methods: entries.map((entry) => ({ label: pipelineLabel(entry.pipeline), searches: entry.searches, misread: entry.misread.map(sentence) })),
    pValue: entries.length === 2 && first && second ? signTest(onlyMisread(second, first), onlyMisread(first, second)) : null,
  };
}

function acceptedOf(run: PublishedRun): ResultsView["accepted"] {
  const saved = run.settings.accepted;
  const reasons = saved?.reasons;
  const totals = reasons && saved.totals[reasons.pipeline];
  if (!saved || !reasons || !totals) return null;
  const jev = run.settings.jev;
  const misread = jev && run.settings.reading?.[jev.pipeline]?.misread;
  return {
    pipeline: reasons.pipeline,
    label: pipelineLabel(reasons.pipeline),
    totals,
    reasons: reasons.reasons,
    checks: [
      ...Object.entries(saved.totals).map(([pipeline, checked]) => ({
        model: run.settings.criteriaCheck?.pipelines[pipeline]?.model ?? pipelineLabel(pipeline),
        totals: checked,
      })),
      ...(jev ? [{ model: JEV_MODEL, totals: jev.totals }] : []),
    ],
    jevWrongInMisread: jev && misread ? misread.reduce((sum, id) => sum + (jev.wrongBySearch[id] ?? 0), 0) : null,
  };
}

function reachOf(run: PublishedRun, briefs: ResultsView["briefs"]): ResultsView["reach"] {
  const pipeline = "full_funnel_haiku";
  const check = run.settings.criteriaCheck;
  const counts = run.settings.rightInReach?.[pipeline];
  const adaptive = check?.pageSize !== undefined && check.pageSize < check.depth;
  if (!check || !adaptive || !counts || briefs.some((brief) => counts[brief.id] === undefined)) return null;
  return {
    label: pipelineLabel(pipeline),
    depth: check.depth,
    right: briefs.reduce((sum, brief) => sum + brief.answerKeySize, 0),
    inReach: briefs.reduce((sum, brief) => sum + (counts[brief.id] ?? 0), 0),
    found: briefs.reduce((sum, brief) => sum + resultFor(run, pipeline, brief.id).foundInTop100, 0),
  };
}

// The t value that leaves 0.625% in each tail with 29 degrees of freedom, for a 98.75% interval
// over 30 paired briefs, so that four intervals hold together at least 95% of the time. scipy 1.14's
// t.ppf(0.99375, 29) gives 2.66320; a one-tailed table for 29 df has 0.00630 at 2.66, 0.00615 at 2.67.
const T_98_75_29_DF = 2.6632;
const INTERVAL_BRIEFS = 30;

type Side = { name: string; score: (briefId: string) => number | null };

function compare(about: About, briefIds: string[], first: Side, second: Side): Comparison {
  const differences = [];
  for (const briefId of briefIds) {
    const a = first.score(briefId);
    const b = second.score(briefId);
    if (a === null || b === null) {
      return { ...about, missing: `The run stores no ${about.metric} for ${(a === null ? first : second).name} on search ${briefId}.` };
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
    return averageReviews(stored);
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

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// A share above 0% never shows as 0%, and one below 100% never as 100%.
export function formatPercent(share: number): string {
  const percent = Math.round(share * 100);
  if (percent === 0 && share > 0) return "<1%";
  if (percent === 100 && share < 1) return ">99%";
  return `${percent}%`;
}
