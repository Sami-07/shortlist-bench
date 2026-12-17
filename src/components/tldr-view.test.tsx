import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PublishedRun } from "@/lib/bench";
import type { StoredExample } from "@/lib/examples";
import type { CriterionResult } from "@/lib/search-detail";
import { shapeResults, type RunExtras } from "@/lib/results";
import { TldrView } from "./tldr-view";

const briefs = Array.from({ length: 30 }, (_, i) => ({ id: `T${i + 1}`, set: "test" as const, family: 1, sentence: "A brief" }));
const odd = (i: number) => i % 2 === 1;

// A published run of the 30 test briefs. Funnel retrieval beats Hybrid on every brief, and on brief
// i the full funnel's adaptive review has checkGain(i) more recall than Funnel retrieval.
function runOf(checkGain: (i: number) => number): { run: PublishedRun; extras: RunExtras } {
  const pipelines = ["hybrid", "funnel", "full_funnel_haiku"];
  const funnelRecall = (i: number) => (odd(i) ? 0.81 : 0.61);
  const scoresOf = (pipeline: string, i: number) =>
    pipeline === "hybrid"
      ? { recallAt100: 0.47, precisionAt10: 0.4, latencyMs: 900 }
      : pipeline === "funnel"
        ? { recallAt100: funnelRecall(i), precisionAt10: 0.62, latencyMs: 2_000 }
        : { recallAt100: funnelRecall(i) + checkGain(i), precisionAt10: 0.97, latencyMs: 61_000 };
  const run: PublishedRun = {
    id: 7,
    finishedAt: new Date("2026-12-16T10:00:00Z"),
    settings: { commit: "abc", firm: { seed: 1, people: 12_345 }, depth: 100, people: null, pipelines, briefs, data: null, resumedAt: [], lostRequests: 0 },
    results: briefs.flatMap((brief, i) =>
      pipelines.map((pipeline) => ({
        briefId: brief.id,
        pipeline,
        answerKeySize: 20,
        foundInTop100: 10,
        precisionAt30: 0.5,
        costUsd: 0.01,
        stoppedAtLimit: false,
        ...scoresOf(pipeline, i),
      })),
    ),
  };
  const review = (recallAt100: number, rPrecision: number) => ({ reviewed: 50, recallAt100, precisionAt10: 0.9, precisionAt30: 0.6, rPrecision, costUsd: null });
  const extras: RunExtras = {
    findings: [{ title: "Misses", body: "Most misses came from how the sentence was read." }],
    // Reading on past the first 50 raises R-precision on every brief.
    recallByDepth: briefs.map((brief, i) => ({
      briefId: brief.id,
      pipeline: "full_funnel_haiku",
      recallByDepth: {
        points: [
          { reviewed: 10, recall: 0.5 },
          { reviewed: 50, recall: 0.6 },
        ],
        fixed: review(funnelRecall(i), 0.6),
        adaptive: review(funnelRecall(i) + checkGain(i), odd(i) ? 0.9 : 0.8),
      },
    })),
    rPrecision: [],
    batchPipelines: [],
  };
  return { run, extras };
}

const relocation: CriterionResult = { pass: true, quote: "Fine with relocating to Singapore", source: { kind: "note", date: "2026-05-21" }, partId: "note 2", unproven: false };

const exampleWith = (answer: CriterionResult, briefId = "D3"): StoredExample => ({
  briefId,
  family: 2,
  sentence: "sales leaders open to moving to Singapore",
  pipeline: "full_funnel_haiku",
  detail: {
    criteria: [
      { kind: "structured", field: "function", value: ["Sales"], mustHave: true },
      { kind: "semantic", field: "relocation", value: ["Singapore"], mustHave: true },
    ],
    lanes: { structured: [], notes: [] },
    checked: [
      {
        personId: 4,
        rank: 1,
        outcome: "checked",
        problem: null,
        results: [{ pass: true, quote: "VP of Sales", source: { kind: "profile" }, partId: "profile", unproven: false }, answer],
        passesMustHaves: answer.pass,
      },
    ],
  },
  people: [
    {
      personId: 4,
      name: "Amara Okafor",
      headline: "VP of Sales at Umber Digital",
      parts: [
        { id: "profile", evidence: { kind: "profile" }, heading: "the CRM's profile", text: "VP of Sales at Umber Digital\nLocation: Austin\nWork history:" },
        { id: "note 2", evidence: { kind: "note", date: "2026-05-21" }, heading: "a recruiter's note", text: "Fine with relocating to Singapore. Expected pay $390k." },
      ],
    },
  ],
  latencyMs: 4_000,
  usage: [],
  madeAt: "2026-12-17T08:00:00.000Z",
  commit: "abc1234",
});

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().replaceAll("&#x27;", "'");
const render = (checkGain: (i: number) => number, examples: StoredExample[] = []) => {
  const { run, extras } = runOf(checkGain);
  return text(renderToStaticMarkup(<TldrView view={shapeResults(run, extras)} examples={examples} />));
};
// The full funnel's gain in recall swings either way, so its range spans zero.
const unsettledCheck = (i: number) => (odd(i) ? 0.12 : -0.1);

describe("the TL;DR page", () => {
  it("reads every number from the published run", () => {
    const shown = render(unsettledCheck);

    expect(shown).toContain("A made-up executive search firm of 12,345 people");
    expect(shown).toContain("Share of the right people found in the first 100 results, over the 30 test searches.");
    expect(shown).toContain("Hybrid plain keyword plus meaning search 47%");
    expect(shown).toContain("Funnel retrieval splits the sentence into criteria first 71%");
    expect(shown).toContain("took the first 10 results from 62% right to 97% right, at about 61 seconds a search.");
  });

  it("marks only a settled gain as settled, and says plainly that the check's gain in people found is not", () => {
    const shown = render(unsettledCheck);

    expect(shown).toContain("Splitting the sentence into criteria helps most. Settled");
    expect(shown).toContain("Reading on until people stop fitting beats stopping at the first 50. Settled");
    expect(shown).toContain("A strong sign, not proof: it was not a planned test. Whether it also finds more of the right people is not settled.");
    expect(shown).not.toContain("that gain is settled");

    const settled = render((i) => (odd(i) ? 0.06 : 0.04));
    expect(settled).toContain("It also finds more of the right people, and that gain is settled.");
    expect(settled).not.toContain("is not settled");
  });

  it("claims nothing settled for a run too small for a range", () => {
    const { run, extras } = runOf(unsettledCheck);
    const one = { ...run, settings: { ...run.settings, briefs: briefs.slice(0, 1) } };
    const shown = text(renderToStaticMarkup(<TldrView view={shapeResults(one, extras)} examples={[]} />));

    expect(shown).not.toContain("Settled");
    expect(shown).not.toContain("settled");
    expect(shown).toContain("took the first 10 results from 62% right to 97% right");
  });

  it("walks through the stored example: the profile beside the note's line that answers the search", () => {
    const shown = render(unsettledCheck, [exampleWith(relocation)]);

    expect(shown).toContain(
      "One real search “sales leaders open to moving to Singapore” The first person it returned was Amara Okafor. " +
        "Their profile VP of Sales at Umber Digital Austin Nothing here says they would move. " +
        "A recruiter's note “Fine with relocating to Singapore” Note, 21 May 2026",
    );
  });

  it("leaves the example out, and draws the rest, when it is missing or its answer is not a proven note", () => {
    const fallbacks = [
      [],
      [exampleWith(relocation, "D1")],
      [exampleWith({ ...relocation, pass: false, quote: "Fine with relocating", source: null, partId: null, unproven: true })],
      [exampleWith({ ...relocation, source: { kind: "profile" }, partId: "profile" })],
    ];
    for (const examples of fallbacks) {
      const shown = render(unsettledCheck, examples);
      expect(shown).not.toContain("One real search");
      expect(shown).toContain("The main result");
    }
  });
});
