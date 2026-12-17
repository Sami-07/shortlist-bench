import { describe, expect, it } from "vitest";
import type { PublishedRun } from "./bench";
import type { Miss } from "./misses";
import { chooseSearch, groupMisses } from "./misses-view";

type Brief = PublishedRun["settings"]["briefs"][number];
const brief = (id: string, set: "dev" | "test"): Brief => ({ id, set, family: 1, sentence: `Sentence ${id}` });

// A published run from each brief's answer-key size and each pipeline's recall and precision in
// the top 10 on it.
function runOf(briefs: Brief[], sizes: Record<string, number>, scores: Record<string, Record<string, [number, number]>>): PublishedRun {
  const pipelines = Object.keys(Object.values(scores)[0] ?? {});
  return {
    id: 12,
    finishedAt: null,
    settings: { commit: "abc", firm: { seed: 1, people: 20_000 }, depth: 100, people: null, pipelines, briefs, data: null, resumedAt: [], lostRequests: 0 },
    results: Object.entries(scores).flatMap(([briefId, byPipeline]) =>
      Object.entries(byPipeline).map(([pipeline, [recall, p10]]) => ({
        briefId,
        pipeline,
        answerKeySize: sizes[briefId] ?? 0,
        foundInTop100: Math.round(recall * (sizes[briefId] ?? 0)),
        recallAt100: recall,
        precisionAt10: p10,
        precisionAt30: 0,
        latencyMs: 1,
        costUsd: 0,
        usage: [],
        rankedPersonIds: [],
        stoppedAtLimit: false,
      })),
    ),
  };
}

// Vector has the best recall on the test briefs, and misses the most people on T2. Keyword misses
// more on T1. The dev brief, which every pipeline does badly on, is not scored.
const run = runOf([brief("T1", "test"), brief("T2", "test"), brief("D1", "dev")], { T1: 10, T2: 40, D1: 20 }, {
  T1: { keyword: [0.5, 0.2], vector: [0.9, 0.5] },
  T2: { keyword: [0.5, 0.2], vector: [0.75, 0.5] },
  D1: { keyword: [0, 0], vector: [0, 0] },
});

describe("choosing the search the Misses page shows", () => {
  it("starts with the best pipeline by recall, on the scored brief where it misses the most people", () => {
    const choice = chooseSearch(run, {});
    expect(choice.pipeline).toBe("vector");
    expect(choice.briefId).toBe("T2");
    expect(choice.pipelines).toEqual([
      { pipeline: "keyword", label: "Keyword", best: false },
      { pipeline: "vector", label: "Vector", best: true },
    ]);
    expect(choice.briefs).toEqual([
      { id: "T1", sentence: "Sentence T1", answerKeySize: 10, found: 9 },
      { id: "T2", sentence: "Sentence T2", answerKeySize: 40, found: 30 },
    ]);
    expect(choice.set).toBe("test");
  });

  it("breaks a tie in recall by precision in the top 10", () => {
    const tied = runOf([brief("T1", "test")], { T1: 10 }, { T1: { keyword: [0.5, 0.1], vector: [0.5, 0.3] } });
    expect(chooseSearch(tied, {}).pipeline).toBe("vector");
  });

  it("shows the pipeline and brief the link names, and the defaults for names it does not know", () => {
    expect(chooseSearch(run, { pipeline: "keyword", brief: "T1" })).toMatchObject({ pipeline: "keyword", briefId: "T1" });
    expect(chooseSearch(run, { pipeline: "keyword" })).toMatchObject({ pipeline: "keyword", briefId: "T2" });
    expect(chooseSearch(run, { pipeline: "nope", brief: "D1" })).toMatchObject({ pipeline: "vector", briefId: "T2" });
  });

  it("gives the limit of a review that stopped there, so the page can say more people may match", () => {
    const criteriaCheck = { pageSize: 10, emptyPages: 4, depth: 1000, pipelines: {} };
    const stopped = { ...run, settings: { ...run.settings, criteriaCheck }, results: run.results.map((result) => ({ ...result, stoppedAtLimit: result.briefId === "T2" })) };
    expect(chooseSearch(stopped, { brief: "T2" }).stoppedAtLimit).toBe(1000);
    expect(chooseSearch(stopped, { brief: "T1" }).stoppedAtLimit).toBeNull();
    expect(chooseSearch(run, {}).stoppedAtLimit).toBeNull();
  });

  it("scores the dev briefs when the run has no test briefs", () => {
    const dev = runOf([brief("D1", "dev")], { D1: 20 }, { D1: { keyword: [0.5, 0.1] } });
    expect(chooseSearch(dev, {})).toMatchObject({ set: "dev", briefId: "D1", pipeline: "keyword" });
  });
});

describe("grouping misses by reason", () => {
  const miss = (personId: number, reason: Miss["reason"]): Miss => ({ personId, name: `P${personId}`, headline: "", reason, detail: "", evidence: [] });

  it("groups misses in the order reasons are tried, and keeps the check's mistakes apart", () => {
    const grouped = groupMisses([miss(1, "stated_plainly"), miss(2, "check_wrong"), miss(3, "stale_title"), miss(4, "stated_plainly"), miss(5, "hard_filter")]);
    expect(grouped.missed.map((group) => [group.reason, group.misses.map((m) => m.personId)])).toEqual([
      ["hard_filter", [5]],
      ["stale_title", [3]],
      ["stated_plainly", [1, 4]],
    ]);
    expect(grouped.checkWrong.map((m) => m.personId)).toEqual([2]);
  });
});
