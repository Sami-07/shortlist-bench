import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PublishedRun } from "@/lib/bench";
import { formatUsd } from "@/lib/format";
import { shapeResults, type ReviewScores, type RunExtras } from "@/lib/results";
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
      stoppedAtLimit: false,
    })),
  };
}

const noExtras: RunExtras = { findings: null, recallByDepth: [], rPrecision: [], batchPipelines: [] };
const scores = (reviewed: number, recallAt100: number): ReviewScores => ({
  reviewed,
  recallAt100,
  precisionAt10: 0.5,
  precisionAt30: 0.4,
  rPrecision: 0.6,
  costUsd: null,
});

const render = (run: PublishedRun, extras: RunExtras) =>
  renderToStaticMarkup(<ResultsView view={shapeResults(run, extras)} />);
const headings = (html: string) => [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((match) => match[1]);

describe("the Results page", () => {
  it("shows only the views whose data the published run holds", () => {
    expect(headings(render(runOf(["keyword", "vector"]), noExtras))).toEqual([
      "Recall against cost per search",
      "Results by pipeline",
      "Four comparisons fixed before the test",
      "Results by type of search",
      "The briefs",
    ]);
  });

  it("puts the findings first and adds recall by review depth, saying which review each row uses", () => {
    const html = render(runOf(["keyword", "full_funnel_haiku", "full_funnel_sonnet"]), {
      ...noExtras,
      findings: [{ title: "Notes matter", body: "Searching notes finds people whose profile is stale." }],
      recallByDepth: [
        {
          briefId: "T1",
          pipeline: "full_funnel_haiku",
          recallByDepth: {
            points: [
              { reviewed: 10, recall: 0.5 },
              { reviewed: 50, recall: 0.9 },
            ],
            fixed: scores(50, 0.9),
            adaptive: scores(30, 0.7),
          },
        },
      ],
    });
    expect(headings(html)).toEqual([
      "What we found",
      "Recall against cost per search",
      "Results by pipeline",
      "Four comparisons fixed before the test",
      "Results by type of search",
      "Recall by review depth",
      "The briefs",
    ]);
    expect(html).toContain("The baselines were barely tuned; the funnel was tuned on ten practice briefs");
    expect(html).toContain("descriptive only: 1 brief each");
    // Haiku's row is its adaptive review, followed by its fixed review; Sonnet's is the fixed one.
    const reviewRows = [...html.matchAll(/<th scope="row"[^>]*>([^<]*)<span[^>]*>(Adaptive review[^<]*|Fixed review[^<]*)<\/span><\/th>/g)];
    expect(reviewRows.map((row) => [row[1], row[2]])).toEqual([
      ["Full funnel (Haiku)", "Adaptive review, the main one"],
      ["Full funnel (Haiku)", "Fixed review of the first 50, as live search runs"],
      ["Full funnel (Sonnet)", "Fixed review of the first 50"],
    ]);
    expect(html).toContain("Adaptive review, the main one, which stops when pages of people stop yielding matches: 30 people");
    expect(html).toContain("Fixed review, which live search runs: the first 50 people, 50 per search");
  });

  it("shows what the fixed review's 50 people cost to check, or says why it cannot", () => {
    const withCost = (costUsd: number | null) =>
      render(runOf(["full_funnel_haiku"]), {
        ...noExtras,
        recallByDepth: [{ briefId: "T1", pipeline: "full_funnel_haiku", recallByDepth: { points: [], fixed: { ...scores(50, 0.9), costUsd }, adaptive: { ...scores(30, 0.7), costUsd: 0.2 } } }],
      });
    const fixedRow = (html: string) => /Fixed review of the first 50, as live search runs<\/span><\/th>(.*?)<\/tr>/.exec(html)?.[1] ?? "";

    const known = withCost(0.0123);
    expect(fixedRow(known)).toContain(`>${formatUsd(0.0123)}</td>`);
    expect(known).toContain("Its cost is what checking those 50 people would have cost live, from each one&#x27;s own check.");
    expect(known).toContain("Full funnel (Haiku) pays the live price for everyone its adaptive review read, 30 people a search on average.");
    expect(known).toContain("People nobody read count as not passing.");

    const unknown = withCost(null);
    expect(fixedRow(unknown)).toMatch(/>—<\/td>$/);
    expect(unknown).toContain("and no cost: the run did not keep which person each check&#x27;s call was about.");
  });

  it("says how many right people were in the adaptive review's reach beside how many it found, when the run saved it", () => {
    const run = runOf(["full_funnel_haiku"]);
    const criteriaCheck = { pageSize: 10, emptyPages: 4, depth: 1000, pipelines: {} };
    const html = render({ ...run, settings: { ...run.settings, criteriaCheck, rightInReach: { full_funnel_haiku: { T1: 11 } } } }, noExtras);
    expect(html).toContain(
      "Of the 12 people who truly match, 11 were in the top 1,000 that Full funnel (Haiku)&#x27;s review could reach and 10 were found in its top 100: " +
        "the search lost 1 before any check, the review 1, by stopping early or judging wrongly.",
    );
    expect(render(run, noExtras)).not.toContain("could reach");
  });

  it("explains a dash for R-precision: a key larger than the 100 people stored, or a run that did not store it", () => {
    const run = runOf(["keyword"]);
    const large = { ...run, results: run.results.map((result) => ({ ...result, answerKeySize: 140 })) };
    expect(render(large, noExtras)).toContain("T1 has more than 100 true matches, and only each search&#x27;s top 100 is stored, except by the full funnels, which keep their whole order.");
    expect(render(run, noExtras)).toContain("A dash means the run did not store it.");
  });

  it("shows each comparison's gap, range and whether it is settled, or why it is left out", () => {
    const briefs = Array.from({ length: 30 }, (_, i) => ({ id: `T${i + 1}`, set: "test" as const, family: 1, sentence: "A brief" }));
    const run = runOf(["funnel", "hybrid"]);
    const results = briefs.flatMap((b, i) =>
      ["funnel", "hybrid"].map((pipeline) => ({ ...run.results[0], briefId: b.id, pipeline, recallAt100: pipeline === "funnel" ? 0.6 + (i % 2) / 10 : 0.5 })),
    );
    const html = render({ ...run, settings: { ...run.settings, pipelines: ["funnel", "hybrid"], briefs }, results }, noExtras);
    const figures = [...html.matchAll(/Funnel retrieval against Hybrid<\/p>.*?<\/div>(.*?)<\/li>/g)].map((row) =>
      [...(row[1] ?? "").matchAll(/<p[^>]*><span[^>]*>[^<]*<\/span>(?:<span[^>]*>)?([^<]*)/g)].map((figure) => figure[1]),
    );
    // scipy 1.14: ttest_rel(funnel, hybrid).confidence_interval(0.9875) is (0.1253, 0.1747).
    expect(figures).toEqual([["+15.0 points", "+12.5 points to +17.5 points", "Settled"]]);
    expect(html).toContain("Left out. The run stores no R-precision for Full funnel (Haiku), adaptive review on brief T1.");
  });

  it("reads without Sonnet when the run left it out: still four comparisons, the fourth with its caveat, and no word of Sonnet", () => {
    const run = runOf(["keyword", "funnel", "hybrid", "full_funnel_haiku", "full_funnel_deepseek"]);
    const html = render({ ...run, settings: { ...run.settings, sonnetLeftOut: true } }, noExtras);
    expect(headings(html)).toContain("Four comparisons fixed before the test");
    expect(html).toContain("all four ranges hold together at least 95% of the time");
    expect(html.match(/<li class="grid/g)).toHaveLength(4);
    expect(html).toContain("Full funnel (DeepSeek) against Full funnel (Haiku), both with adaptive review");
    expect(html).toContain("DeepSeek V4.1 Flash also wrote the recruiter notes the checkers read");
    expect(html).not.toContain("Sonnet");
  });

  it("says how many of DeepSeek's searches ran at once after the others", () => {
    const run = runOf(["keyword", "full_funnel_haiku", "full_funnel_deepseek"]);
    const parallel = render({ ...run, settings: { ...run.settings, deepseekAtOnce: 3 } }, noExtras);
    expect(parallel).toContain(
      "The other pipelines ran one search at a time, with nothing beside them. Full funnel (DeepSeek) ran its searches afterwards, 3 at a time, so its latency was measured under that load.",
    );
    // A run saved before searches ran at once says nothing of it.
    expect(render(run, noExtras)).not.toContain("ran afterwards");
  });

  it("says plainly that the fourth comparison was not run on a run that holds Sonnet rather than DeepSeek", () => {
    const html = render(runOf(["keyword", "funnel", "hybrid", "full_funnel_haiku", "full_funnel_sonnet"]), noExtras);
    expect(html.match(/<li class="grid/g)).toHaveLength(4);
    expect(html).toContain("Left out. This run has no Full funnel (DeepSeek), so this comparison was not run.");
  });

  it("still draws the page for a run naming a pipeline this site does not know", () => {
    const html = render(runOf(["keyword", "funnel_a"]), noExtras);
    expect(html).toContain(">funnel_a</th>");
  });

  it("shows a range end just below zero as −0.0, not as touching zero, and leaves it not settled", () => {
    const briefs = Array.from({ length: 30 }, (_, i) => ({ id: `T${i + 1}`, set: "test" as const, family: 1, sentence: "A brief" }));
    const run = runOf(["funnel", "hybrid"]);
    // The differences alternate 0.2987 and -0.1013: the range runs from about -0.0002 to +0.1976.
    const results = briefs.flatMap((b, i) =>
      ["funnel", "hybrid"].map((pipeline) => ({ ...run.results[0], briefId: b.id, pipeline, recallAt100: pipeline === "funnel" ? (i % 2 === 0 ? 0.7987 : 0.3987) : 0.5 })),
    );
    const html = render({ ...run, settings: { ...run.settings, pipelines: ["funnel", "hybrid"], briefs }, results }, noExtras);
    const figures = [...html.matchAll(/Funnel retrieval against Hybrid<\/p>.*?<\/div>(.*?)<\/li>/g)].map((row) =>
      [...(row[1] ?? "").matchAll(/<p[^>]*><span[^>]*>[^<]*<\/span>(?:<span[^>]*>)?([^<]*)/g)].map((figure) => figure[1]),
    );
    expect(figures).toEqual([["+9.9 points", "−0.0 points to +19.8 points", "Not settled"]]);
  });

  it("shows latency as not measured, never as a number, for a pipeline run through the batch API", () => {
    const html = render(runOf(["funnel_a", "funnel_b"]), { ...noExtras, batchPipelines: ["funnel_b"] });
    const rowCells = (rowName: string) =>
      [...html.matchAll(new RegExp(`<th scope="row"[^>]*>${rowName}</th>(.*?)</tr>`, "g"))].map((row) =>
        [...(row[1] ?? "").matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((cell) => cell[1]),
      );
    expect(rowCells("funnel_a")[0]?.slice(4, 5)).toEqual(["900 ms"]);
    expect(rowCells("funnel_b")[0]?.slice(4, 5)).toEqual(["Not measured"]);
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
          pipeline: "keyword",
          label: "Keyword",
          briefs: 1,
          points: [
            { reviewed: 10, recall: 0.5 },
            { reviewed: 500, recall: 0.9 },
          ],
          fixed: scores(50, 0.5),
          adaptive: scores(620, 0.9),
        }}
      />,
    );
    const lefts = [...html.matchAll(/left:([\d.]+)%/g)].map((match) => Number(match[1]));
    expect(lefts.length).toBeGreaterThan(0);
    expect(Math.max(...lefts)).toBeLessThanOrEqual(100);
  });
});
