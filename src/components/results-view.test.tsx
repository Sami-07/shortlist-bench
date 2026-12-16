import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PipelineSummary, ResultsView as View } from "@/lib/results";
import { PipelineDiagram } from "./pipeline-diagram";
import { ResultsView } from "./results-view";

const summary = (pipeline: string, label: string, costUsd: number): PipelineSummary => ({
  pipeline,
  label,
  recallAt100: 0.8,
  precisionAt10: 0.4,
  precisionAt30: 0.2,
  medianLatencyMs: 900,
  p95LatencyMs: 1_500,
  costUsd,
});

const base: View = {
  runId: 3,
  finishedAt: new Date("2026-12-16T10:00:00Z"),
  firmPeople: 20_000,
  sampledPeople: null,
  set: "test",
  briefs: [{ id: "T1", family: 1, sentence: "Was VP Engineering at a Series B fintech", answerKeySize: 12 }],
  pipelines: [summary("keyword", "Keyword", 0), summary("vector", "Vector", 0.000001)],
  families: [
    {
      family: 1,
      name: "Past seat in a time window",
      hard: "They hold a different job today",
      briefs: 1,
      cells: [
        { pipeline: "keyword", recallAt100: 0.8, precisionAt10: 0.4 },
        { pipeline: "vector", recallAt100: 0.8, precisionAt10: 0.4 },
      ],
    },
  ],
  comparison: null,
  reviewDepth: null,
  findings: null,
};

const headings = (html: string) => [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((match) => match[1]);

describe("the Results page", () => {
  it("shows only the views whose data the published run holds", () => {
    expect(headings(renderToStaticMarkup(<ResultsView view={base} />))).toEqual([
      "Quality against cost per search",
      "The pipelines",
      "Results by pipeline",
      "Results by type of search",
      "The briefs",
    ]);
  });

  it("adds the findings, the two-model comparison and recall by review depth once the run has them", () => {
    const view: View = {
      ...base,
      findings: [{ title: "Notes matter", body: "Searching notes finds people whose profile is stale." }],
      comparison: { cheaper: summary("funnel_haiku", "Haiku", 0.01), dearer: summary("funnel_sonnet", "Sonnet", 0.05) },
      reviewDepth: {
        label: "Keyword",
        briefs: 1,
        points: [
          { reviewed: 10, recall: 0.5 },
          { reviewed: 50, recall: 0.9 },
        ],
        adaptiveReviewed: 30,
      },
    };
    const html = renderToStaticMarkup(<ResultsView view={view} />);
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

  it("says when the run searched only a sample, or was scored on practice briefs", () => {
    const html = renderToStaticMarkup(<ResultsView view={{ ...base, sampledPeople: 200, set: "dev" }} />);
    expect(html).toContain("It searched only 200 of the firm&#x27;s");
    expect(html).toContain("answer key counts only the people in the sample");
    expect(html).toContain("practice briefs, the dev set used for tuning");
  });

  it("still draws the diagram for a run naming a pipeline this site has no stages for", () => {
    const pipelines = [
      { pipeline: "keyword", label: "Keyword" },
      { pipeline: "funnel_a", label: "funnel_a" },
    ];
    const html = renderToStaticMarkup(<PipelineDiagram pipelines={pipelines} />);
    expect(html).toContain("Not drawn: funnel_a");
    expect(html).toContain("Keyword search");
  });
});
