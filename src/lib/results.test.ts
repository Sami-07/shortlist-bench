import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import type { PublishedRun } from "./bench";
import { formatLatency, formatPercent, formatUsd, readRunExtras, shapeResults, type RunExtras } from "./results";
import { openTestDatabases } from "./test-database";

type Brief = PublishedRun["settings"]["briefs"][number];
type Score = { recall: number; p10: number; p30?: number; latencyMs: number; costUsd: number };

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
        answerKeySize: 12,
        recallAt100: score.recall,
        precisionAt10: score.p10,
        precisionAt30: score.p30 ?? 0,
        latencyMs: score.latencyMs,
        costUsd: score.costUsd,
        usage: [],
        rankedPersonIds: [],
      })),
    ),
  };
}

const noExtras: RunExtras = { findings: null, recallByDepth: [], modelComparison: null, batchPipelines: [] };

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
        label: "Keyword",
        recallAt100: 0.375,
        precisionAt10: 0.15000000000000002,
        precisionAt30: 0,
        medianLatencyMs: 150,
        p95LatencyMs: 200,
        costUsd: 0,
      },
      {
        pipeline: "vector",
        label: "Vector",
        recallAt100: 0.875,
        precisionAt10: 0.5,
        precisionAt30: 0,
        medianLatencyMs: 400,
        p95LatencyMs: 500,
        costUsd: 0.000003,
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
        name: "Past seat in a time window",
        hard: "They hold a different job today",
        briefs: 1,
        cells: [
          { pipeline: "keyword", recallAt100: 0.5, precisionAt10: 0.2 },
          { pipeline: "vector", recallAt100: 1, precisionAt10: 0.6 },
        ],
      },
      {
        family: 2,
        name: "Evidence only in notes",
        hard: "Relocation, pay or the next role are never on the profile",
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
    expect(view.comparison).toBeNull();
    expect(view.reviewDepth).toBeNull();
    expect(view.findings).toBeNull();
  });

  it("compares the pair the run's settings name, and only when the run has both", () => {
    const score = (costUsd: number): Score => ({ recall: 0.8, p10: 0.5, latencyMs: 4_000, costUsd });
    const run = runOf([brief("T1", "test", 1)], {
      T1: { keyword: score(0), funnel_a: score(0.01), funnel_b: score(0.05) },
    });
    const compared = (modelComparison: [string, string]) =>
      shapeResults(run, { ...noExtras, modelComparison }).comparison?.map((summary) => [summary.pipeline, summary.costUsd]);
    expect(compared(["funnel_b", "funnel_a"])).toEqual([
      ["funnel_b", 0.05],
      ["funnel_a", 0.01],
    ]);
    expect(compared(["funnel_a", "funnel_c"])).toBeUndefined();
    expect(compared(["funnel_a", "funnel_a"])).toBeUndefined();
  });

  it("has no latency for a pipeline whose model calls went through the batch API", () => {
    const [keyword, vector] = shapeResults(twoTestBriefs, { ...noExtras, batchPipelines: ["vector"] }).pipelines;
    expect([keyword?.medianLatencyMs, keyword?.p95LatencyMs]).toEqual([150, 200]);
    expect([vector?.medianLatencyMs, vector?.p95LatencyMs]).toEqual([null, null]);
  });

  it("passes the findings through", () => {
    const findings = [{ title: "A finding", body: "What it means." }];
    expect(shapeResults(twoTestBriefs, { ...noExtras, findings }).findings).toEqual(findings);
  });
});

describe("recall by review depth", () => {
  const depthRow = (briefId: string, recalls: [number, number], adaptiveReviewed: number | null) => ({
    briefId,
    pipeline: "keyword",
    recallByDepth: {
      points: [
        { reviewed: 10, recall: recalls[0] },
        { reviewed: 50, recall: recalls[1] },
      ],
      adaptiveReviewed,
    },
  });

  it("averages recall at each depth over the scored briefs and marks where adaptive mode stopped on average", () => {
    const extras = { ...noExtras, recallByDepth: [depthRow("T1", [0.2, 0.6], 30), depthRow("T2", [0.4, 0.8], 50)] };
    expect(shapeResults(twoTestBriefs, extras).reviewDepth).toEqual({
      label: "Keyword",
      briefs: 2,
      points: [
        { reviewed: 10, recall: 0.30000000000000004 },
        { reviewed: 50, recall: 0.7 },
      ],
      adaptiveReviewed: 40,
    });
  });

  it("ignores the dev briefs' sweep when the test briefs are scored", () => {
    const extras = {
      ...noExtras,
      recallByDepth: [depthRow("T1", [0.2, 0.6], null), depthRow("T2", [0.4, 0.8], null), depthRow("D1", [1, 1], null)],
    };
    expect(shapeResults(twoTestBriefs, extras).reviewDepth?.points).toEqual([
      { reviewed: 10, recall: 0.30000000000000004 },
      { reviewed: 50, recall: 0.7 },
    ]);
  });

  it("refuses a sweep that covers only some of the scored briefs", () => {
    const extras = { ...noExtras, recallByDepth: [depthRow("T1", [0.2, 0.6], null)] };
    expect(() => shapeResults(twoTestBriefs, extras)).toThrow("recall by review depth for 1 of its 2 scored briefs");
  });

  it("refuses an adaptive stopping point recorded for some briefs only", () => {
    const extras = { ...noExtras, recallByDepth: [depthRow("T1", [0.2, 0.6], 30), depthRow("T2", [0.4, 0.8], null)] };
    expect(() => shapeResults(twoTestBriefs, extras)).toThrow("adaptive stopping point for some briefs only");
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
      insert into bench.result (run_id, brief_id, pipeline, answer_key_size, recall_at_100, precision_at_10,
        precision_at_30, latency_ms, cost_usd, ranked_person_ids)
      values (${id}, 'T1', 'keyword', 1, 1, 0.1, 0.1, 5, 0, '{}')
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
        modelComparison: null,
        batchPipelines: [],
      });
    } finally {
      await close();
    }
  });

  it("reads findings and the sweep once a run saves them in the columns the page expects", async () => {
    const { owner, site, close } = await openTestDatabases();
    try {
      const id = await insertRun(owner, { modelComparison: ["funnel_a", "funnel_b"], batchPipelines: ["funnel_b"] });
      await sql`alter table bench.run add column findings jsonb`.execute(owner);
      await sql`alter table bench.result add column recall_by_depth jsonb`.execute(owner);
      const findings = [{ title: "A finding", body: "What it means." }];
      const sweep = { points: [{ reviewed: 10, recall: 0.5 }, { reviewed: 20, recall: 1 }], adaptiveReviewed: 20 };
      await sql`update bench.run set findings = ${JSON.stringify(findings)}::jsonb where id = ${id}`.execute(owner);
      await sql`update bench.result set recall_by_depth = ${JSON.stringify(sweep)}::jsonb`.execute(owner);

      expect(await readRunExtras(site, id)).toEqual({
        findings,
        recallByDepth: [{ briefId: "T1", pipeline: "keyword", recallByDepth: sweep }],
        modelComparison: ["funnel_a", "funnel_b"],
        batchPipelines: ["funnel_b"],
      });
    } finally {
      await close();
    }
  });
});

describe("formatting", () => {
  it("writes tiny costs in full dollars, never in exponent form", () => {
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.00000067)).toBe("$0.00000067");
    expect(formatUsd(0.0029)).toBe("$0.0029");
    expect(formatUsd(0.01)).toBe("$0.01");
  });

  it("writes latency in milliseconds under a second and seconds above, and says when it was not measured", () => {
    expect(formatLatency(887.4)).toBe("887 ms");
    expect(formatLatency(20_123)).toBe("20.1 s");
    expect(formatLatency(null)).toBe("Not measured");
  });

  it("never rounds a share above 0% down to 0%, or one below 100% up to 100%", () => {
    expect([0, 0.004, 0.25, 0.996, 1].map(formatPercent)).toEqual(["0%", "<1%", "25%", ">99%", "100%"]);
  });
});
