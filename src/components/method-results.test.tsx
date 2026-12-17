import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Judge, MethodRun, ReviewResult } from "@/lib/method";
import stored from "@/lib/worked-example.json";
import { WorkedExample } from "@/lib/worked-example";
import { resultSections } from "./method-results";
import { WorkedExampleView } from "./worked-example-view";

const run: MethodRun = { runId: 7, set: "test", briefs: 30, batchPipelines: [], agreement: [], reviews: null };
const review = (pageSize: number, depth: number, reviewed: number): ReviewResult => ({
  runId: depth,
  review: { pageSize, emptyPages: 3, depth },
  recallAt100: 0.8,
  precisionAt10: 0.9,
  precisionAt30: 0.7,
  reviewed,
  medianLatencyMs: null,
  costUsd: 0.03,
});
const rate = { count: 45, of: 50, value: 0.9, low: 0.79, high: 0.96 };
const judge: Judge = {
  judge: "haiku",
  model: "claude-haiku-5-5",
  thinking: "adaptive thinking, medium effort",
  latencyMs: null,
  score: { pairs: 50, accuracy: rate, falsePass: rate, falseFail: rate },
  meaning: "Measured only on records that hold the answer.",
  caveats: ["The prompt was written from Haiku's own mistakes."],
};

describe("the Method page's stored results", () => {
  it("shows no section until its data exists", () => {
    expect(resultSections({ run: null, judges: null })).toEqual([]);
    expect(resultSections({ run, judges: null })).toEqual([]);
  });

  it("shows the check's agreement, the two reviews and the judge check, with the judge check's meaning and caveats", () => {
    const sections = resultSections({
      run: { ...run, agreement: [{ label: "Full funnel (Haiku)", agree: 90, scored: 100, falsePass: 6, falseFail: 4 }], reviews: [review(50, 50, 50), review(10, 500, 164)] },
      judges: [judge],
    });
    expect(sections.map((section) => section.id)).toEqual(["check-agreement", "review", "judge-check"]);
    const html = renderToStaticMarkup(<>{sections.map((section) => <div key={section.id}>{section.body}</div>)}</>);
    expect(html).toContain("Fixed: the top 50");
    expect(html).toContain("Adaptive: pages of 10, stopping after 3 pages in a row where nobody passes, at most 500");
    expect(html).toContain("164");
    expect(html).toContain("Claude Haiku 5.5");
    expect(html).toContain("90% (79% to 96%)");
    expect(html).toContain("Batch API");
    expect(html).toContain(judge.meaning);
    expect(html).toContain("The prompt was written from Haiku&#x27;s own mistakes.");
  });
});

describe("the worked example", () => {
  it("follows the stored person from the hidden seat to the answer key", () => {
    const example = WorkedExample.parse(stored);
    const html = renderToStaticMarkup(<WorkedExampleView example={example} />);
    const newest = example.seats.at(-1);
    expect(html).toContain(`${newest?.level}, ${newest?.function}: ${newest?.company}`);
    expect(html).toContain(`one of the ${example.answerKeySize} people in its answer key`);
    expect(html).toContain("The profile is stale");
  });
});
