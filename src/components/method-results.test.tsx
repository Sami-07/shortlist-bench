import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MethodPage from "@/app/method/page";
import type { MethodRun } from "@/lib/method";
import stored from "@/lib/worked-example.json";
import { WorkedExample } from "@/lib/worked-example";
import { CheckAgreement } from "./method-results";
import { WorkedExampleView } from "./worked-example-view";

const text = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const row = (label: string) => ({ label, agree: 90, scored: 100, falsePass: 6, falseFail: 4 });
const run: MethodRun = { runId: 7, set: "test", briefs: 30, agreement: [row("Full funnel (Haiku)")] };

describe("the criteria check's agreement", () => {
  it("shows each full funnel's agreement with what it leaves out", () => {
    const shown = text(renderToStaticMarkup(<CheckAgreement run={run} />));
    expect(shown).toContain("In run 7, the published run, each verdict on one criterion for the first 50 people of each of the 30 test briefs");
    expect(shown).toContain("Refused, cut-off or failed checks, and criteria whose truth cannot be told, are left out.");
    expect(shown).toContain("so this is not judging skill alone");
    expect(shown).toContain("Full funnel (Haiku)90%10064");
    expect(shown).not.toContain("Sonnet");
  });

  it("shows DeepSeek's agreement as over the first people of its own search, and Sonnet's over Haiku's", () => {
    const agreement = [row("Full funnel (Haiku)"), row("Full funnel (Sonnet)"), row("Full funnel (DeepSeek)")];
    const shown = text(renderToStaticMarkup(<CheckAgreement run={{ ...run, agreement }} />));
    expect(shown).toContain("the same people for Haiku and Sonnet.");
    expect(shown).toContain("Full funnel (DeepSeek) read the brief into criteria and ranked people itself, so its first 50 are its own.");
    expect(shown).toContain("Full funnel (DeepSeek)9");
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

describe("the Method page's disclosures", () => {
  const html = renderToStaticMarkup(<MethodPage />);
  const page = text(html);

  it("says the firm is invented, its matches planted and every tested fact in the record", () => {
    expect(page).toContain("Every person is invented");
    expect(page).toContain("Matches are planted");
    expect(page).toContain("Every tested fact is somewhere in the visible record; a real firm's record often lacks it.");
  });

  it("says who built what, and how the tuning and the test briefs touched", () => {
    expect(page).toContain("one person designed the data, approved the briefs and built the funnel");
    expect(page).toContain("The funnel had a full tuning pass; the other methods were hardly tuned.");
    expect(page).toContain("drafted with a Claude model and reviewed by the author");
    expect(page).toContain("The parser's first prompt was written by someone who had read the test briefs too.");
    expect(page).toContain("removed before the parser ran on any test brief");
    expect(page).toContain("come in six families, each written to one pattern, so they are not fully independent");
  });

  it("says DeepSeek checks notes it wrote, the full funnels can check different criteria, and a quote can mislead", () => {
    expect(page).toContain("checks people in Full funnel (DeepSeek), so it checks notes it wrote");
    expect(page).toContain("so the two full funnels can check different criteria for the same brief");
    expect(page).toContain("A verified quote can still mislead");
    expect(page).toContain("a repeat run can differ slightly");
  });

  it("ends by pointing to the docs for the full detail", () => {
    expect(html).toContain('href="https://github.com/Sami-07/shortlist-bench/tree/main/docs"');
  });
});
