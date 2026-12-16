import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PublishedRun } from "@/lib/bench";
import { shapeResults, type RunExtras } from "@/lib/results";
import { ResultsView } from "./results-view";
import { ReviewDepthChart } from "./review-depth-chart";

// A published run of one test brief, every pipeline scoring the same.
function runOf(pipelines: string[], people: number[] | null = null): PublishedRun {
  return {
    id: 3,
    finishedAt: new Date("2026-12-16T10:00:00Z"),
    settings: {
      commit: "abc",
      firm: { seed: 1, people: 20_000 },
      depth: 100,
      people,
      pipelines,
      briefs: [{ id: "T1", set: "test", family: 1, sentence: "Was VP Engineering at a Series B fintech" }],
      data: null,
      resumedAt: [],
      lostRequests: 0,
    },
    results: pipelines.map((pipeline) => ({
      briefId: "T1",
      pipeline,
      answerKeySize: 12,
      foundInTop100: 10,
      recallAt100: 0.8,
      precisionAt10: 0.4,
      precisionAt30: 0.2,
      latencyMs: 900,
      costUsd: 0.01,
      usage: [],
      rankedPersonIds: [],
    })),
  };
}

const noExtras: RunExtras = { findings: null, recallByDepth: [], modelComparison: null, batchPipelines: [] };

const render = (run: PublishedRun, extras: RunExtras) =>
  renderToStaticMarkup(<ResultsView view={shapeResults(run, extras)} />);
const headings = (html: string) => [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((match) => match[1]);

describe("the Results page", () => {
  it("shows only the views whose data the published run holds", () => {
    expect(headings(render(runOf(["keyword", "vector"]), noExtras))).toEqual([
      "Quality against cost per search",
      "The pipelines",
      "Results by pipeline",
      "Results by type of search",
      "The briefs",
    ]);
  });

  it("adds the findings, the two-model comparison and recall by review depth once the run has them", () => {
    const html = render(runOf(["keyword", "funnel_a", "funnel_b"]), {
      findings: [{ title: "Notes matter", body: "Searching notes finds people whose profile is stale." }],
      recallByDepth: [
        {
          briefId: "T1",
          pipeline: "funnel_a",
          recallByDepth: {
            points: [
              { reviewed: 10, recall: 0.5 },
              { reviewed: 50, recall: 0.9 },
            ],
            adaptiveReviewed: 30,
          },
        },
      ],
      modelComparison: ["funnel_a", "funnel_b"],
      batchPipelines: [],
    });
    expect(headings(html)).toEqual([
      "Quality against cost per search",
      "What we found",
      "The pipelines",
      "Results by pipeline",
      "Results by type of search",
      "Same pipeline, two models",
      "Recall by review depth",
      "The briefs",
    ]);
    expect(html).toContain("reviewed 30 people per");
  });

  it("still draws the page for a run naming a pipeline this site has no diagram stages for", () => {
    const html = render(runOf(["keyword", "funnel_a"]), noExtras);
    expect(html).toContain("Not drawn: funnel_a");
    expect(html).toContain("Keyword search");
  });

  it("shows latency as not measured, never as a number, for a pipeline run through the batch API", () => {
    const html = render(runOf(["funnel_a", "funnel_b"]), {
      ...noExtras,
      modelComparison: ["funnel_a", "funnel_b"],
      batchPipelines: ["funnel_b"],
    });
    const rowCells = (rowName: string) =>
      [...html.matchAll(new RegExp(`<th scope="row"[^>]*>${rowName}</th>(.*?)</tr>`, "g"))].map((row) =>
        [...(row[1] ?? "").matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((cell) => cell[1]),
      );
    expect(rowCells("funnel_b")[0]?.slice(3, 5)).toEqual(["Not measured", "Not measured"]);
    expect(rowCells("Median latency")).toEqual([["900 ms", "Not measured"]]);
    expect(html).toContain("only live calls are timed");
  });

  it("says when the run searched only a sample, or was scored on practice briefs", () => {
    const run = runOf(["keyword"], Array.from({ length: 200 }, (_, i) => i + 1));
    const briefs = run.settings.briefs.map((brief) => ({ ...brief, set: "dev" as const }));
    const html = render({ ...run, settings: { ...run.settings, briefs } }, noExtras);
    expect(html).toContain("It searched only 200 of the firm&#x27;s");
    expect(html).toContain("answer key counts only the people in the sample");
    expect(html).toContain("practice briefs, the dev set used for tuning");
  });
});

describe("the review-depth chart", () => {
  it("keeps the adaptive line inside the plot when adaptive mode reviewed more people than the sweep's deepest point", () => {
    const html = renderToStaticMarkup(
      <ReviewDepthChart
        depth={{
          label: "Keyword",
          briefs: 1,
          points: [
            { reviewed: 10, recall: 0.5 },
            { reviewed: 500, recall: 0.9 },
          ],
          adaptiveReviewed: 620,
        }}
      />,
    );
    const lefts = [...html.matchAll(/left:([\d.]+)%/g)].map((match) => Number(match[1]));
    expect(lefts.length).toBeGreaterThan(0);
    expect(Math.max(...lefts)).toBeLessThanOrEqual(100);
  });
});
