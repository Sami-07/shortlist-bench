import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JUDGE_CHECK_CAVEATS, JUDGE_CHECK_MEANING, type StoredJudge } from "@/lib/judge-score";
import type { MethodRun } from "@/lib/method";
import stored from "@/lib/worked-example.json";
import { WorkedExample } from "@/lib/worked-example";
import { CheckModelRows, FullFunnelTerms, resultSections } from "./method-results";
import { WorkedExampleView } from "./worked-example-view";

const run: MethodRun = { runId: 7, set: "test", briefs: 30, sonnet: false, sonnetLeftOut: false, batchPipelines: [], agreement: [], reviews: null };
const rate = { count: 45, of: 50, value: 0.9, low: 0.79, high: 0.96 };
const split = { pairs: 50, noVerdict: 2, unprovenPasses: 0, accuracy: rate, falsePass: rate, falseFail: rate };
const judge = (name: "haiku" | "sonnet", model: string): StoredJudge => ({
  judge: name,
  model,
  settings: {},
  thinking: "adaptive thinking at medium effort",
  calls: 20,
  outcomes: { checked: 19, refused: 1, cut_off: 0, failed: 0 },
  costUsd: 0.01,
  latencyMs: null,
  score: { ...split, nearMissesLetThrough: { count: 2, of: 80, value: 0.025, low: 0.007, high: 0.087 }, byField: {}, byEvidence: {} },
  comparisons: { [name === "haiku" ? "sonnet" : "haiku"]: { calls: 20, pairs: 50, difference: 0.02, firstBetter: 4, secondBetter: 2, pValue: 0.69 } },
  meaning: JUDGE_CHECK_MEANING,
  caveats: JUDGE_CHECK_CAVEATS,
});

describe("the Method page's stored results", () => {
  it("shows no section until its data exists", () => {
    expect(resultSections({ run: null, judges: [], failed: false })).toEqual([]);
    expect(resultSections({ run, judges: [], failed: false })).toEqual([]);
  });

  it("shows the check's agreement, the two reviews and the judge check, with what each leaves out", () => {
    const sections = resultSections({
      run: {
        ...run,
        agreement: [{ label: "Full funnel (Haiku)", agree: 90, scored: 100, falsePass: 6, falseFail: 4 }],
        reviews: {
          fixed: { recallAt100: 0.8, precisionAt10: 0.9, precisionAt30: 0.7, rPrecision: 0.62, reviewed: 50, costUsd: null },
          adaptive: { recallAt100: 0.85, precisionAt10: 0.9, precisionAt30: 0.7, rPrecision: 0.78, reviewed: 164, costUsd: null, medianLatencyMs: null },
          sweep: { depth: 500, api: "batch", costUsd: 1.2 },
        },
      },
      judges: [judge("haiku", "claude-haiku-5-5"), judge("sonnet", "claude-sonnet-5-5")],
      failed: false,
    });
    expect(sections.map((section) => section.id)).toEqual(["check-agreement", "review", "judge-check"]);
    const html = renderToStaticMarkup(<>{sections.map((section) => <div key={section.id}>{section.body}</div>)}</>);
    expect(html).toContain("Refused, cut-off or failed checks");
    expect(html).toContain("164");
    expect(html.replace(/<[^>]*>/g, "|")).toContain("R-precision||62%||78%");
    expect(html).toContain("$1.2 over all 30 briefs, at batch price");
    expect(html).toContain("People never checked count as not passing");
    expect(html.match(/Not measured/g)).toHaveLength(2);
    expect(html).toContain("Claude Haiku 5.5");
    expect(html.replace(/<[^>]*>/g, "|")).toContain("90%|79% to 96%");
    expect(html).toContain("2 of 80");
    expect(html).toContain("2 of 50");
    expect(html).toContain("counts as wrong");
    expect(html.match(/Claude Haiku 5.5 and Claude Sonnet 5.5, p = 0.69/g)).toHaveLength(1);
    expect(html).toContain("No winner is declared");
    expect(html).toContain("Measured only on records that hold the answer");
    expect(html.match(/<li>/g)).toHaveLength(JUDGE_CHECK_CAVEATS.length);
  });

  it("shows adaptive review's latency only when measured, and a batch price only when the run says so", () => {
    const [review] = resultSections({
      run: {
        ...run,
        reviews: {
          fixed: { recallAt100: 0.8, precisionAt10: 0.9, precisionAt30: 0.7, rPrecision: 0.62, reviewed: 50, costUsd: null },
          adaptive: { recallAt100: 0.85, precisionAt10: 0.9, precisionAt30: 0.7, rPrecision: 0.78, reviewed: 164, costUsd: null, medianLatencyMs: 61_000 },
          sweep: { depth: 500, api: "live", costUsd: 2.3 },
        },
      },
      judges: [],
      failed: false,
    });
    const html = renderToStaticMarkup(<>{review?.body}</>);
    expect(html).toContain("61.0 s");
    expect(html.match(/Not measured/g)).toHaveLength(1);
    expect(html).toContain("$2.3 over all 30 briefs.");
    expect(html).not.toContain("batch price");
    expect(html).not.toContain("Not known");
  });

  it("says when R-precision is not known, rather than showing a number", () => {
    const [review] = resultSections({
      run: {
        ...run,
        reviews: {
          fixed: { recallAt100: 0.8, precisionAt10: 0.9, precisionAt30: 0.7, rPrecision: null, reviewed: 50, costUsd: null },
          adaptive: { recallAt100: 0.85, precisionAt10: 0.9, precisionAt30: 0.7, rPrecision: 0.78, reviewed: 164, costUsd: null, medianLatencyMs: 61_000 },
          sweep: null,
        },
      },
      judges: [],
      failed: false,
    });
    const html = renderToStaticMarkup(<>{review?.body}</>);
    expect(html).toContain("<td class=\"py-3 pl-4 text-right\">Not known</td><td class=\"py-3 pl-4 text-right\">78%</td>");
    expect(html).toContain("more than the 100 people a search stores");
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

describe("the Method page without Sonnet", () => {
  const text = (node: ReactNode) => renderToStaticMarkup(<>{node}</>).replace(/<[^>]*>/g, "");

  it("names Sonnet in the pipelines and models only when the published run has it", () => {
    expect(text(<dl><FullFunnelTerms sonnet /></dl>)).toContain("Sonnet");
    expect(text(<table><tbody><CheckModelRows sonnet /></tbody></table>)).toContain("Full funnel (Sonnet)");
    expect(text(<dl><FullFunnelTerms sonnet={false} /></dl>)).not.toContain("Sonnet");
    expect(text(<table><tbody><CheckModelRows sonnet={false} /></tbody></table>)).not.toContain("Sonnet");
  });

  it("says the full funnels can check different criteria for the same brief, not only with a different model", () => {
    const terms = text(<dl><FullFunnelTerms sonnet={false} /></dl>);
    expect(terms).toContain("The checker is not the only difference");
    expect(terms).toContain("So two full funnels can check different criteria for the same brief");
    expect(terms).not.toContain("differ only");
    expect(text(<dl><FullFunnelTerms sonnet /></dl>)).toContain("Full funnel (Sonnet) is checked by batch on Haiku");
  });

  it("shows DeepSeek's agreement as over the first people of its own search", () => {
    const row = (label: string) => ({ label, agree: 90, scored: 100, falsePass: 6, falseFail: 4 });
    const agreement = [row("Full funnel (Haiku)"), row("Full funnel (Sonnet)"), row("Full funnel (DeepSeek)")];
    const [agreed] = resultSections({ run: { ...run, sonnet: true, agreement }, judges: [], failed: false }).map((section) => text(section.body));
    expect(agreed).toContain("the same people for Haiku and Sonnet.");
    expect(agreed).toContain("Full funnel (DeepSeek) read the brief into criteria and ranked people itself, so its first 50 are its own");
    expect(agreed).toContain("Full funnel (DeepSeek)9");
  });

  it("says nothing of Sonnet in the reviews, and says in the judge check that it answers the model question", () => {
    const reviews = {
      fixed: { recallAt100: 0.8, precisionAt10: 0.9, precisionAt30: 0.7, rPrecision: 0.62, reviewed: 50, costUsd: null },
      adaptive: { recallAt100: 0.85, precisionAt10: 0.9, precisionAt30: 0.7, rPrecision: 0.78, reviewed: 164, costUsd: null, medianLatencyMs: null },
      sweep: null,
    };
    const agreement = [{ label: "Full funnel (Haiku)", agree: 90, scored: 100, falsePass: 6, falseFail: 4 }];
    const sections = resultSections({
      run: { ...run, sonnetLeftOut: true, agreement, reviews },
      judges: [judge("haiku", "claude-haiku-5-5"), judge("sonnet", "claude-sonnet-5-5")],
      failed: false,
    });
    const [agreed, review, judged] = sections.map((section) => text(section.body));
    expect(agreed).not.toContain("both models");
    expect(review).not.toContain("Sonnet");
    expect(judged).toContain("The published run left the Sonnet full funnel out, so this check is what answers whether a dearer model would judge better.");
    const withSonnet = resultSections({ run: { ...run, sonnet: true, agreement, reviews }, judges: [judge("haiku", "claude-haiku-5-5")], failed: false });
    expect(text(withSonnet[1]?.body)).toContain("Full funnel (Sonnet) checked the same first 50");
    expect(text(withSonnet[2]?.body)).not.toContain("left the Sonnet full funnel out");
  });
});
