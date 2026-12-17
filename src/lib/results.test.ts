import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import type { PublishedRun } from "./bench";
import { REVIEWS } from "./full-funnel";
import { formatPercent, readRunExtras, rPrecision, shapeResults, type ReviewScores, type RunExtras } from "./results";
import { openTestDatabases } from "../test-helpers/test-database";

type Brief = PublishedRun["settings"]["briefs"][number];
type Score = { recall: number; p10: number; p30?: number; latencyMs: number; costUsd: number; keySize?: number };

const brief = (id: string, set: "dev" | "test", family: number): Brief => ({ id, set, family, sentence: `Sentence ${id}` });

// A published run from scores keyed by brief id, then pipeline.
function runOf(briefs: Brief[], scores: Record<string, Record<string, Score>>): PublishedRun {
  const pipelines = Object.keys(Object.values(scores)[0] ?? {});
  return {
    id: 7,
    finishedAt: new Date("2026-12-16T10:00:00Z"),
    settings: { commit: "abc", firm: { seed: 1, people: 20_000 }, depth: 100, people: null, pipelines, briefs, data: null, resumedAt: [], lostRequests: 0 },
    results: Object.entries(scores).flatMap(([briefId, byPipeline]) =>
      Object.entries(byPipeline).map(([pipeline, score]) => ({
        briefId,
        pipeline,
        answerKeySize: score.keySize ?? 12,
        foundInTop100: Math.round(score.recall * (score.keySize ?? 12)),
        recallAt100: score.recall,
        precisionAt10: score.p10,
        precisionAt30: score.p30 ?? 0,
        latencyMs: score.latencyMs,
        costUsd: score.costUsd,
        stoppedAtLimit: false,
      })),
    ),
  };
}

const noExtras: RunExtras = { findings: null, recallByDepth: [], rPrecision: [], batchPipelines: [] };

const twoTestBriefs = runOf([brief("T1", "test", 1), brief("T2", "test", 2), brief("D1", "dev", 1)], {
  T1: {
    keyword: { recall: 0.5, p10: 0.2, latencyMs: 100, costUsd: 0 },
    vector: { recall: 1, p10: 0.6, latencyMs: 300, costUsd: 0.000002 },
  },
  T2: {
    keyword: { recall: 0.25, p10: 0.1, latencyMs: 200, costUsd: 0 },
    vector: { recall: 0.75, p10: 0.4, latencyMs: 500, costUsd: 0.000004 },
  },
  D1: {
    keyword: { recall: 0, p10: 0, latencyMs: 9_000, costUsd: 0 },
    vector: { recall: 0, p10: 0, latencyMs: 9_000, costUsd: 1 },
  },
});

describe("shapeResults", () => {
  it("averages each pipeline over the test briefs only, leaving out the dev briefs tuned on", () => {
    const view = shapeResults(twoTestBriefs, noExtras);
    expect(view.set).toBe("test");
    expect(view.briefs.map((b) => b.id)).toEqual(["T1", "T2"]);
    expect(view.pipelines).toEqual([
      {
        pipeline: "keyword",
        label: "Keyword search",
        recallAt100: 0.375,
        precisionAt10: 0.15000000000000002,
        rPrecision: null,
        medianLatencyMs: 150,
        costUsd: 0,
        review: null,
      },
      {
        pipeline: "vector",
        label: "Meaning search",
        recallAt100: 0.875,
        precisionAt10: 0.5,
        rPrecision: null,
        medianLatencyMs: 400,
        costUsd: 0.000003,
        review: null,
      },
    ]);
  });

  it("scores a run of dev briefs alone on them and says so", () => {
    const run = runOf([brief("D1", "dev", 1)], { D1: { keyword: { recall: 1, p10: 0.3, latencyMs: 10, costUsd: 0 } } });
    const view = shapeResults(run, noExtras);
    expect(view.set).toBe("dev");
    expect(view.pipelines[0]?.recallAt100).toBe(1);
  });

  it("breaks the scores down by family, in family order", () => {
    const view = shapeResults(twoTestBriefs, noExtras);
    expect(view.families).toEqual([
      {
        family: 1,
        name: "A past job in a time window",
        hard: "They hold a different job today",
        briefs: 1,
        cells: [
          { pipeline: "keyword", recallAt100: 0.5, precisionAt10: 0.2 },
          { pipeline: "vector", recallAt100: 1, precisionAt10: 0.6 },
        ],
      },
      {
        family: 2,
        name: "Facts only in notes",
        hard: "Moving, pay or the next job wanted are never on the profile",
        briefs: 1,
        cells: [
          { pipeline: "keyword", recallAt100: 0.25, precisionAt10: 0.1 },
          { pipeline: "vector", recallAt100: 0.75, precisionAt10: 0.4 },
        ],
      },
    ]);
  });

  it("refuses a run that is missing a brief's result for a pipeline, rather than averaging fewer briefs", () => {
    const run = twoTestBriefs;
    const missing = { ...run, results: run.results.filter((r) => !(r.briefId === "T2" && r.pipeline === "vector")) };
    expect(() => shapeResults(missing, noExtras)).toThrow("Run 7 has no result for brief T2 in pipeline vector");
  });

  it("leaves out the views whose data the run does not hold", () => {
    const view = shapeResults(twoTestBriefs, noExtras);
    expect(view.reviewDepth).toBeNull();
    expect(view.reach).toBeNull();
    expect(view.findings).toBeNull();
  });

  it("has no latency for a pipeline whose model calls went through the batch API", () => {
    const [keyword, vector] = shapeResults(twoTestBriefs, { ...noExtras, batchPipelines: ["vector"] }).pipelines;
    expect(keyword?.medianLatencyMs).toBe(150);
    expect(vector?.medianLatencyMs).toBeNull();
  });

  it("passes the findings through", () => {
    const findings = [{ title: "A finding", body: "What it means." }];
    expect(shapeResults(twoTestBriefs, { ...noExtras, findings }).findings).toEqual(findings);
  });
});

const reviewScores = (reviewed: number, recallAt100: number, rPrecision: number | null): ReviewScores => ({
  reviewed,
  recallAt100,
  precisionAt10: 0.5,
  precisionAt30: 0.4,
  rPrecision,
  costUsd: null,
});

describe("recall by review depth", () => {
  const depthRow = (briefId: string, recalls: [number, number], fixed: ReviewScores | null, adaptive: ReviewScores | null) => ({
    briefId,
    pipeline: "keyword",
    recallByDepth: {
      points: [
        { reviewed: 10, recall: recalls[0] },
        { reviewed: 50, recall: recalls[1] },
      ],
      fixed,
      adaptive,
    },
  });

  it("averages recall at each depth, and each review's scores, over the scored briefs", () => {
    const extras = {
      ...noExtras,
      recallByDepth: [
        depthRow("T1", [0.2, 0.6], reviewScores(50, 0.6, 0.5), reviewScores(30, 0.7, 0.75)),
        depthRow("T2", [0.4, 0.8], reviewScores(40, 0.8, null), reviewScores(50, 0.9, 0.25)),
      ],
    };
    expect(shapeResults(twoTestBriefs, extras).reviewDepth).toEqual({
      pipeline: "keyword",
      label: "Keyword search",
      briefs: 2,
      points: [
        { reviewed: 10, recall: 0.30000000000000004 },
        { reviewed: 50, recall: 0.7 },
      ],
      fixed: { reviewed: 45, recallAt100: 0.7, precisionAt10: 0.5, precisionAt30: 0.4, rPrecision: null, costUsd: null },
      adaptive: { reviewed: 40, recallAt100: 0.8, precisionAt10: 0.5, precisionAt30: 0.4, rPrecision: 0.5, costUsd: null },
    });
  });

  it("says the swept pipeline's list came from its adaptive review, Sonnet's from the fixed one, and DeepSeek's from the run's", () => {
    const score: Score = { recall: 0.5, p10: 0.5, latencyMs: 10, costUsd: 0 };
    const run = runOf([brief("T1", "test", 1)], { T1: { keyword: score, full_funnel_haiku: score, full_funnel_sonnet: score, full_funnel_deepseek: score } });
    const adaptive = { ...run, settings: { ...run.settings, criteriaCheck: { ...REVIEWS.adaptive, pipelines: {} } } };
    const row = { ...depthRow("T1", [0.2, 0.6], reviewScores(50, 0.6, 0.5), reviewScores(30, 0.7, 0.75)), pipeline: "full_funnel_haiku" };
    const reviews = shapeResults(adaptive, { ...noExtras, recallByDepth: [row] }).pipelines.map((summary) => [summary.pipeline, summary.review]);
    expect(reviews).toEqual([
      ["keyword", null],
      ["full_funnel_haiku", "adaptive"],
      ["full_funnel_sonnet", "fixed"],
      ["full_funnel_deepseek", "adaptive"],
    ]);
  });

  it("ignores the dev briefs' sweep when the test briefs are scored", () => {
    const extras = {
      ...noExtras,
      recallByDepth: [depthRow("T1", [0.2, 0.6], null, null), depthRow("T2", [0.4, 0.8], null, null), depthRow("D1", [1, 1], null, null)],
    };
    expect(shapeResults(twoTestBriefs, extras).reviewDepth?.points).toEqual([
      { reviewed: 10, recall: 0.30000000000000004 },
      { reviewed: 50, recall: 0.7 },
    ]);
  });

  it("refuses a sweep that covers only some of the scored briefs", () => {
    const extras = { ...noExtras, recallByDepth: [depthRow("T1", [0.2, 0.6], null, null)] };
    expect(() => shapeResults(twoTestBriefs, extras)).toThrow("recall by review depth for 1 of its 2 scored briefs");
  });

  it("refuses a review's scores recorded for some briefs only", () => {
    const extras = {
      ...noExtras,
      recallByDepth: [depthRow("T1", [0.2, 0.6], null, reviewScores(30, 0.5, 0.5)), depthRow("T2", [0.4, 0.8], null, null)],
    };
    expect(() => shapeResults(twoTestBriefs, extras)).toThrow("the adaptive review's scores for some briefs only");
  });
});

describe("who the review could reach", () => {
  const haiku = runOf([brief("T1", "test", 1), brief("T2", "test", 2), brief("D1", "dev", 1)], {
    T1: { full_funnel_haiku: { recall: 0.5, p10: 0.2, latencyMs: 1, costUsd: 0, keySize: 10 } },
    T2: { full_funnel_haiku: { recall: 0.75, p10: 0.2, latencyMs: 1, costUsd: 0, keySize: 20 } },
    D1: { full_funnel_haiku: { recall: 0, p10: 0, latencyMs: 1, costUsd: 0, keySize: 30 } },
  });
  const adaptive = { pageSize: 10, emptyPages: 4, depth: 1000, pipelines: {} };
  const withReach = (criteriaCheck: typeof adaptive, rightInReach: Record<string, Record<string, number>>) => ({
    ...haiku,
    settings: { ...haiku.settings, criteriaCheck, rightInReach },
  });

  it("counts, over the scored briefs, the right people in the order the adaptive review could reach beside those it found", () => {
    const view = shapeResults(withReach(adaptive, { full_funnel_haiku: { T1: 8, T2: 19, D1: 30 } }), noExtras);
    expect(view.reach).toEqual({ label: "Criteria search + AI check (Claude Haiku)", depth: 1000, right: 30, inReach: 27, found: 20 });
  });

  it("shows nothing when a scored brief has no count, or the review was fixed", () => {
    expect(shapeResults(withReach(adaptive, { full_funnel_haiku: { T1: 8 } }), noExtras).reach).toBeNull();
    expect(shapeResults(withReach({ ...adaptive, pageSize: 50, depth: 50 }, { full_funnel_haiku: { T1: 8, T2: 19 } }), noExtras).reach).toBeNull();
  });
});

describe("R-precision", () => {
  it("is precision in the top R, where R is the size of the answer key", () => {
    // R is 4: two of the top 4 are in the key; person 9 at place 5 does not count.
    expect(rPrecision([1, 7, 2, 8, 9], [1, 2, 9, 10])).toBe(0.5);
    // A ranking shorter than R counts its empty places as misses.
    expect(rPrecision([1], [1, 2])).toBe(0.5);
  });

  it("cannot be known for an answer key larger than the 100 people stored", () => {
    const key = Array.from({ length: 101 }, (_, i) => i + 1);
    expect(rPrecision(key.slice(0, 100), key)).toBeNull();
  });

  it("averages a pipeline's stored R-precision only when every scored brief has one", () => {
    const stored = (briefId: string, pipeline: string, value: number) => ({ briefId, pipeline, rPrecision: value });
    const [keyword, vector] = shapeResults(twoTestBriefs, {
      ...noExtras,
      rPrecision: [stored("T1", "keyword", 0.5), stored("T2", "keyword", 0.25), stored("T1", "vector", 1)],
    }).pipelines;
    expect(keyword?.rPrecision).toBe(0.375);
    expect(vector?.rPrecision).toBeNull();
  });

  it("names the briefs whose answer key is larger than the 100 people stored, and keeps the R-precision a full funnel worked out from its whole order", () => {
    const score = (keySize: number): Score => ({ recall: 0.5, p10: 0.5, latencyMs: 10, costUsd: 0, keySize });
    const run = runOf([brief("T1", "test", 1), brief("T2", "test", 1)], { T1: { full_funnel_haiku: score(140) }, T2: { full_funnel_haiku: score(12) } });
    const extras = { ...noExtras, rPrecision: [{ briefId: "T1", pipeline: "full_funnel_haiku", rPrecision: 0.5 }, { briefId: "T2", pipeline: "full_funnel_haiku", rPrecision: 0.25 }] };
    const shaped = shapeResults(run, extras);
    expect(shaped.keysOverStoredDepth).toEqual(["T1"]);
    expect(shaped.pipelines.find((row) => row.pipeline === "full_funnel_haiku")?.rPrecision).toBe(0.375);
  });
});

describe("the four comparisons", () => {
  const thirty = Array.from({ length: 30 }, (_, i) => brief(`T${i + 1}`, "test", (i % 6) + 1));
  // Funnel retrieval and Hybrid with recalls set by brief; the rest score the same everywhere.
  const runWith = (briefs: Brief[], hybridRecall: (i: number) => number) =>
    runOf(
      briefs,
      Object.fromEntries(
        briefs.map((b, i) => {
          const flat: Score = { recall: 0.5, p10: 0.5, latencyMs: 10, costUsd: 0 };
          return [b.id, { funnel: { ...flat, recall: ((i * 7) % 11) / 10 }, hybrid: { ...flat, recall: hybridRecall(i) } }];
        }),
      ),
    );
  const comparison = (run: PublishedRun, extras: RunExtras, title: string) => {
    const found = shapeResults(run, extras).comparisons.find((c) => c.title.startsWith(title));
    if (!found) throw new Error(`No comparison titled ${title}`);
    return found;
  };

  it("gives the paired mean and its 98.75% interval over 30 briefs, as scipy's paired t-test gives them", () => {
    // scipy 1.14: ttest_rel(funnel, hybrid).confidence_interval(0.9875) is (-0.022411, 0.335745), mean 0.156667.
    const notSettled = comparison(runWith(thirty, (i) => ((i * 3) % 8) / 10), noExtras, "Criteria search against Hybrid search");
    if ("missing" in notSettled) throw new Error(notSettled.missing);
    expect(notSettled.differences).toHaveLength(30);
    expect(notSettled.meanDifference).toBeCloseTo(0.156667, 6);
    expect(notSettled.interval?.low).toBeCloseTo(-0.022411, 5);
    expect(notSettled.interval?.high).toBeCloseTo(0.335745, 5);
    expect(notSettled.interval?.settled).toBe(false);

    // scipy 1.14 gives (0.199923, 0.513411) here: the whole range is above zero.
    const settled = comparison(runWith(thirty, (i) => ((i * 3) % 4) / 10), noExtras, "Criteria search against Hybrid search");
    if ("missing" in settled) throw new Error(settled.missing);
    expect(settled.interval?.low).toBeCloseTo(0.199923, 5);
    expect(settled.interval?.high).toBeCloseTo(0.513411, 5);
    expect(settled.interval?.settled).toBe(true);
  });

  it("makes no interval for a run of other than 30 briefs", () => {
    const tenBriefs = comparison(runWith(thirty.slice(0, 10), () => 0.2), noExtras, "Criteria search against Hybrid search");
    expect("interval" in tenBriefs && tenBriefs.interval).toBeNull();
  });

  it("leaves out a comparison whose pipeline or brief the run lacks, and says which", () => {
    const run = runWith(thirty, () => 0.2);
    expect(comparison(run, noExtras, "Criteria search + AI check (Claude Haiku) against Criteria search")).toMatchObject({
      missing: "The run stores no right people found for Criteria search + AI check (Claude Haiku), reading until people stop fitting on search T1.",
    });
  });

  // Both full funnels of a run that reviewed adaptively, with R-precision set by pipeline and brief.
  const score: Score = { recall: 0.5, p10: 0.5, latencyMs: 10, costUsd: 0 };
  const checkersRun = (pipelines: string[], review = REVIEWS.adaptive) => {
    const run = runOf(thirty, Object.fromEntries(thirty.map((b) => [b.id, Object.fromEntries(pipelines.map((pipeline) => [pipeline, score]))])));
    return { ...run, settings: { ...run.settings, criteriaCheck: { ...review, pipelines: {} } } };
  };
  const rPrecisions = (pipeline: string, of: (i: number) => number, briefs = thirty) => briefs.map((b, i) => ({ briefId: b.id, pipeline, rPrecision: of(i) }));

  it("compares DeepSeek with Haiku, both with adaptive review, on each one's own R-precision, beside the caveat of who wrote the notes", () => {
    const extras = { ...noExtras, rPrecision: [...rPrecisions("full_funnel_deepseek", (i) => (i % 2 === 0 ? 0.75 : 0.5)), ...rPrecisions("full_funnel_haiku", () => 0.5)] };

    const fourth = comparison(checkersRun(["full_funnel_haiku", "full_funnel_deepseek"]), extras, "Criteria search + AI check (DeepSeek) against Criteria search + AI check (Claude Haiku)");

    expect(fourth).toMatchObject({ metric: "right people at the top", meanDifference: 0.125, interval: { settled: true } });
    expect(fourth.question).toContain("Whether DeepSeek V4.1 Flash checks people better than Claude Haiku 5.5.");
    expect(fourth.question).toContain("so the two can check different criteria for the same search");
    expect(fourth.question).toContain("DeepSeek V4.1 Flash also wrote the recruiter notes the checkers read, so it may find its own wording easier");
    expect(fourth.question).toContain("who truly fits comes from the hidden facts, not the notes");
    expect(shapeResults(checkersRun(["full_funnel_haiku", "full_funnel_deepseek"]), extras).comparisons).toHaveLength(4);
  });

  it("says plainly that comparison 4 was not run on a run without DeepSeek, such as one with Sonnet, or one reviewed fixed", () => {
    const sonnetRun = checkersRun(["full_funnel_haiku", "full_funnel_sonnet"]);
    const sonnetExtras = { ...noExtras, rPrecision: [...rPrecisions("full_funnel_sonnet", () => 0.5), ...rPrecisions("full_funnel_haiku", () => 0.5)] };
    expect(comparison(sonnetRun, sonnetExtras, "Criteria search + AI check (DeepSeek) against")).toMatchObject({
      missing: "This run has no Criteria search + AI check (DeepSeek), so this comparison was not run.",
    });
    expect(shapeResults(sonnetRun, sonnetExtras).comparisons).toHaveLength(4);

    const fixed = checkersRun(["full_funnel_haiku", "full_funnel_deepseek"], REVIEWS.fixed);
    expect(comparison(fixed, noExtras, "Criteria search + AI check (DeepSeek) against")).toMatchObject({
      missing: "This run's AI checks did not read until people stopped fitting, so this comparison was not run.",
    });

    const someBriefs = { ...noExtras, rPrecision: [...rPrecisions("full_funnel_deepseek", () => 0.5), ...rPrecisions("full_funnel_haiku", () => 0.5, thirty.slice(1))] };
    expect(comparison(checkersRun(["full_funnel_haiku", "full_funnel_deepseek"]), someBriefs, "Criteria search + AI check (DeepSeek) against")).toMatchObject({
      missing: "The run stores no right people at the top for Criteria search + AI check (Claude Haiku) on search T1.",
    });
  });
});

describe("readRunExtras", () => {
  const insertRun = async (owner: Awaited<ReturnType<typeof openTestDatabases>>["owner"], settings: object = {}) => {
    const { id } = await owner
      .insertInto("bench.run")
      .values({ settings: JSON.stringify(settings) })
      .returning("id")
      .executeTakeFirstOrThrow();
    await sql`
      insert into bench.result (run_id, brief_id, pipeline, answer_key_size, found_in_top_100, recall_at_100,
        precision_at_10, precision_at_30, latency_ms, cost_usd, ranked_person_ids)
      values (${id}, 'T1', 'keyword', 1, 1, 1, 0.1, 0.1, 5, 0, '{}')
    `.execute(owner);
    return id;
  };

  it("reads nothing extra, through the site login, while no run saves findings or a review-depth sweep", async () => {
    const { owner, site, close } = await openTestDatabases();
    try {
      const id = await insertRun(owner);
      expect(await readRunExtras(site, id)).toEqual({
        findings: null,
        recallByDepth: [],
        rPrecision: [],
        batchPipelines: [],
      });
    } finally {
      await close();
    }
  });

  it("reads findings, the sweep with both reviews and R-precision once a run saves them in the columns the page expects", async () => {
    const { owner, site, close } = await openTestDatabases();
    try {
      const id = await insertRun(owner, { batchPipelines: ["funnel_b"] });
      const findings = [{ title: "A finding", body: "What it means." }];
      const sweep = {
        points: [{ reviewed: 10, recall: 0.5 }, { reviewed: 20, recall: 1 }],
        fixed: reviewScores(50, 1, 0.5),
        adaptive: reviewScores(20, 1, null),
      };
      await sql`update bench.run set findings = ${JSON.stringify(findings)}::jsonb where id = ${id}`.execute(owner);
      await sql`update bench.result set recall_by_depth = ${JSON.stringify(sweep)}::jsonb, r_precision = 0.25`.execute(owner);

      expect(await readRunExtras(site, id)).toEqual({
        findings,
        recallByDepth: [{ briefId: "T1", pipeline: "keyword", recallByDepth: sweep }],
        rPrecision: [{ briefId: "T1", pipeline: "keyword", rPrecision: 0.25 }],
        batchPipelines: ["funnel_b"],
      });
    } finally {
      await close();
    }
  });

  it("reads the sweep of a search whose pool was empty, which an adaptive review read nobody of", async () => {
    const { owner, site, close } = await openTestDatabases();
    try {
      const id = await insertRun(owner);
      const sweep = { points: [{ reviewed: 10, recall: 0 }, { reviewed: 20, recall: 0 }], fixed: reviewScores(0, 0, 0), adaptive: reviewScores(0, 0, 0) };
      await sql`update bench.result set recall_by_depth = ${JSON.stringify(sweep)}::jsonb`.execute(owner);

      expect((await readRunExtras(site, id)).recallByDepth).toEqual([{ briefId: "T1", pipeline: "keyword", recallByDepth: sweep }]);
    } finally {
      await close();
    }
  });

  it("shows what a run saved before both reviews were kept has: its points, and neither review", async () => {
    const { owner, site, close } = await openTestDatabases();
    try {
      const id = await insertRun(owner);
      const old = { points: [{ reviewed: 10, recall: 0.5 }, { reviewed: 20, recall: 1 }], adaptiveReviewed: 20 };
      await sql`update bench.result set recall_by_depth = ${JSON.stringify(old)}::jsonb`.execute(owner);

      expect((await readRunExtras(site, id)).recallByDepth).toEqual([
        { briefId: "T1", pipeline: "keyword", recallByDepth: { points: old.points, fixed: null, adaptive: null } },
      ]);
    } finally {
      await close();
    }
  });
});

describe("formatting", () => {
  it("never rounds a share above 0% down to 0%, or one below 100% up to 100%", () => {
    expect([0, 0.004, 0.25, 0.996, 1].map(formatPercent)).toEqual(["0%", "<1%", "25%", ">99%", "100%"]);
  });
});
