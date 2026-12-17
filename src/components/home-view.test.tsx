import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PublishedRun } from "@/lib/bench";
import type { StoredExample } from "@/lib/examples";
import type { CriterionResult } from "@/lib/search-detail";
import { shapeResults, type RunExtras } from "@/lib/results";
import { HomeView } from "./home-view";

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
  return text(renderToStaticMarkup(<HomeView view={shapeResults(run, extras)} examples={examples} />));
};
// The full funnel's gain in recall swings either way, so its range spans zero.
const unsettledCheck = (i: number) => (odd(i) ? 0.12 : -0.1);

describe("the home page", () => {
  it("reads every number from the published run", () => {
    const shown = render(unsettledCheck);

    expect(shown).toContain("A synthetic executive search firm of 12,345 people");
    expect(shown).toContain("30 test searches");
    expect(shown).toContain("search methods compared");
    expect(shown).toContain("Share of the right people found in the first 100 results, over the 30 test searches.");
    expect(shown).toContain("Hybrid search keyword and meaning search together 47%");
    expect(shown).toContain("Criteria search splits the sentence into criteria, then searches jobs and notes 71%");
    expect(shown).toContain("made the first 10 results 97% right, up from 62%, at about 61 seconds a search.");
  });

  it("marks only a clear gain as clear, and says plainly that the check's gain in people found is too close to call", () => {
    const shown = render(unsettledCheck);

    expect(shown).toContain("Splitting the search into criteria found 71% of the right people, against 47% for hybrid search, and did better on 30 of the 30 searches. Unlikely to be luck");
    expect(shown).toContain("Reading until people stop fitting, instead of only the first 50, put more of the right people at the top: 85% against 60%. Unlikely to be luck");
    expect(shown).toContain(
      "This was not one of the four planned comparisons, so it is a strong sign, not proof. Whether it also finds more of the right people is too close to call.",
    );
    expect(shown).toContain("Unlikely to be luck: the gap holds across the 30 test searches. Too close to call: the gap could be luck.");
    expect(shown).not.toContain("and that is unlikely to be luck");

    const clear = render((i) => (odd(i) ? 0.06 : 0.04));
    expect(clear).toContain("It also finds more of the right people, and that is unlikely to be luck.");
    expect(clear).not.toContain("too close to call.");
  });

  it("says how many of everyone the AI check accepted were right, only when the run was published with the reasons", () => {
    const { run, extras } = runOf(unsettledCheck);
    const totals = { searches: 30, searchesNoneWrong: 17, accepted: 1291, acceptedWrongly: 286, rightRead: 1034, rightTurnedDown: 29, averageRightShare: 0.8995 };
    const reasons = { pipeline: "full_funnel_haiku", reasons: [{ what: "Vague words.", people: 286, next: "Show how the sentence was read." }] };
    const withAccepted = { ...run, settings: { ...run.settings, accepted: { totals: { full_funnel_haiku: totals }, reasons } } };
    const shown = text(renderToStaticMarkup(<HomeView view={shapeResults(withAccepted, extras)} examples={[]} />));

    expect(shown).toContain("In an average search, 90% of the people it accepted were right. Counting everyone from all 30 searches together, it was 78%.");
    expect(render(unsettledCheck)).not.toContain("of the people it accepted were right");
  });

  it("claims nothing clear for a run too small for a range", () => {
    const { run, extras } = runOf(unsettledCheck);
    const one = { ...run, settings: { ...run.settings, briefs: briefs.slice(0, 1) } };
    const shown = text(renderToStaticMarkup(<HomeView view={shapeResults(one, extras)} examples={[]} />));

    expect(shown).not.toContain("Unlikely to be luck");
    expect(shown).not.toContain("Too close to call");
    expect(shown).toContain("made the first 10 results 97% right, up from 62%");
  });

  it("walks through the stored example: the profile beside the note's line that answers the search", () => {
    const shown = render(unsettledCheck, [exampleWith(relocation)]);

    expect(shown).toContain(
      "One example search “sales leaders open to moving to Singapore” The first person it returned was Amara Okafor. " +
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
      expect(shown).not.toContain("One example search");
      expect(shown).toContain("The main result");
    }
  });
});
