import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MethodPage from "@/app/method/page";
import type { MethodRun } from "@/lib/method";
import stored from "@/lib/worked-example.json";
import { WorkedExample } from "@/lib/worked-example";
import type { StoredJudge } from "@/lib/judge-score";
import { LlmEvalsDetail } from "./llm-evals";
import { CheckAgreement } from "./method-results";
import { WorkedExampleView } from "./worked-example-view";

const text = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const row = (label: string) => ({ label, agree: 90, scored: 100, falsePass: 6, falseFail: 4 });
const run: MethodRun = { runId: 7, set: "test", briefs: 30, agreement: [row("Criteria search + AI check (Claude Haiku)")] };

describe("the AI check's agreement", () => {
  it("shows each full funnel's agreement with what it leaves out", () => {
    const shown = text(renderToStaticMarkup(<CheckAgreement run={run} />));
    expect(shown).toContain("In the published run, each answer on one criterion for the first 50 people of each of the 30 test searches");
    expect(shown).toContain("Refused, cut-off or failed checks, and criteria whose truth cannot be told, are left out.");
    expect(shown).toContain("so this is not judging skill alone");
    expect(shown).toContain("Criteria search + AI check (Claude Haiku)90%10064");
    expect(shown).not.toContain("Sonnet");
    expect(shown).not.toContain("run 7");
  });

  it("shows DeepSeek's agreement as over the first people of its own search, and Sonnet's over Haiku's", () => {
    const agreement = [row("Criteria search + AI check (Claude Haiku)"), row("Criteria search + AI check (Claude Sonnet)"), row("Criteria search + AI check (DeepSeek)")];
    const shown = text(renderToStaticMarkup(<CheckAgreement run={{ ...run, agreement }} />));
    expect(shown).toContain("the same people for Haiku and Sonnet.");
    expect(shown).toContain("Criteria search + AI check (DeepSeek) split the search into criteria and ranked people itself, so its first 50 are its own.");
    expect(shown).toContain("Criteria search + AI check (DeepSeek)9");
  });
});

describe("the LLM evals in full", () => {
  it("shows each model's ranges, setting and how it ran, with the stored caveats once", () => {
    const rate = (count: number, of: number, low: number, high: number) => ({ count, of, value: count / of, low, high });
    const split = { pairs: 474, noVerdict: 0, unprovenPasses: 0, accuracy: rate(457, 474, 0.92, 0.98), falsePass: rate(4, 236, 0.01, 0.05), falseFail: rate(13, 238, 0.03, 0.09) };
    const judge = (name: StoredJudge["judge"], model: string): StoredJudge => ({
      judge: name, model, settings: {}, thinking: "adaptive thinking at medium effort", calls: 158, outcomes: { checked: 158, refused: 0, cut_off: 0, failed: 0 }, costUsd: 0.04, latencyMs: name === "deepseek" ? { median: 4_496, p90: 9_609 } : null,
      score: { ...split, nearMissesLetThrough: rate(2, 80, 0.01, 0.09), byField: {}, byEvidence: {} }, comparisons: {}, meaning: "Measured only on records that hold the answer.", caveats: ["DeepSeek also wrote the notes."],
    });
    const shown = text(renderToStaticMarkup(<LlmEvalsDetail judges={[judge("deepseek", "deepseek-ai/deepseek-v4.1-flash-1214"), judge("haiku", "claude-haiku-5-5")]} />));
    expect(shown).toContain("Claude Haiku 5.5adaptive thinking at medium effort96%92% to 98%2 of 801% to 9%");
    expect(shown).toContain("Live, middle time 4.5 s");
    expect(shown).toContain("Batch");
    expect(shown.match(/Measured only on records that hold the answer\./g)).toHaveLength(1);
    expect(shown.match(/DeepSeek also wrote the notes\./g)).toHaveLength(1);

    // Jev's set-up in full, the same questions given to Haiku, and every pair's p-value.
    const comparison = (difference: number, pValue: number) => ({ calls: 158, pairs: 474, difference, firstBetter: 0, secondBetter: 0, pValue });
    const sameQuestions = { model: "claude-haiku-5-5", thinking: "adaptive thinking at medium effort", score: { ...judge("haiku", "claude-haiku-5-5").score, accuracy: rate(461, 474, 0.93, 0.99), falsePass: rate(0, 236, 0, 0.03) }, comparison: comparison(0.013, 0.125) };
    const jev = { ...judge("jev", "jev-1.16.0"), thinking: "none", comparisons: {}, sameQuestions };
    const haiku = { ...judge("haiku", "claude-haiku-5-5"), comparisons: { jev: comparison(-0.021, 0.021) } };
    const withJev = text(renderToStaticMarkup(<LlmEvalsDetail judges={[haiku, jev]} />));
    expect(withJev).toContain("Here each model but Jev 1.16 used the AI check's own instructions");
    expect(withJev).toContain("Claude Sonnet 5.5, at high thinking, wrote its questions from each search");
    expect(withJev).toContain("Claude Haiku 5.5 given the same questions got 461 of 474 right, wrongly said yes to 0 and no to 13");
    expect(withJev).toContain("Jev 1.16 and Claude Haiku 5.5 given the same questions are too close to call (p = 0.13).");
    expect(withJev).toContain("Jev 1.16 got more right than Claude Haiku 5.5 (p = 0.021).");
  });
});

describe("the worked example", () => {
  it("follows the stored person from the hidden job to the right people", () => {
    const example = WorkedExample.parse(stored);
    const html = renderToStaticMarkup(<WorkedExampleView example={example} />);
    const newest = example.seats.at(-1);
    expect(html).toContain(`${newest?.level}, ${newest?.function}: ${newest?.company}`);
    expect(html).toContain(`one of its ${example.answerKeySize} right people`);
    expect(html).toContain("The profile is out of date");
  });
});

describe("the Method page's disclosures", () => {
  const html = renderToStaticMarkup(<MethodPage />);
  const page = text(html);

  it("says the firm is synthetic, its right people planted and every tested fact in the records", () => {
    expect(page).toContain("Every person is synthetic");
    expect(page).toContain("Right people are planted");
    expect(page).toContain("Every tested fact is somewhere in the visible records; a real firm's records often lack it.");
  });

  it("says who built what, and how the tuning and the test searches touched", () => {
    expect(page).toContain("One person designed the data, approved the searches and built criteria search.");
    expect(page).toContain("Criteria search had a full tuning pass; the other methods were hardly tuned.");
    expect(page).toContain("drafted with a Claude model and reviewed by the author");
    expect(page).toContain("The first prompt for splitting a search into criteria was written by someone who had read the test searches too.");
    expect(page).toContain("removed before it ran on any test search");
    expect(page).toContain("The 30 test searches come in six types, each written to one pattern, so they are not fully independent");
  });

  it("says DeepSeek checks notes it wrote, the AI-checked methods can check different criteria, and a quote can mislead", () => {
    expect(page).toContain("checks people in Criteria search + AI check (DeepSeek), so it checks notes it wrote");
    expect(page).toContain("so the two AI-checked methods can check different criteria for the same search");
    expect(page).toContain("A quote found in the record can still mislead");
    expect(page).toContain("a repeat run can differ slightly");
  });

  it("ends by pointing to the docs for the full detail", () => {
    expect(html).toContain('href="https://github.com/Sami-07/shortlist-bench/tree/main/docs"');
  });
});
