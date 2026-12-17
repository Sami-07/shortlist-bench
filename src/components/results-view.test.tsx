import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PublishedRun } from "@/lib/bench";
import { formatUsd } from "@/lib/format";
import type { StoredJudge } from "@/lib/judge-score";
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
      "Results by search method",
      "What to improve next",
      "Right people found, against cost",
      "How time and cost were measured",
      "Four comparisons fixed before the test",
      "Results by type of search",
      "The test searches",
    ]);
  });

  it("puts the findings first and adds how much reading more people helps, saying how each row reads", () => {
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
      "Results by search method",
      "What to improve next",
      "Right people found, against cost",
      "How time and cost were measured",
      "Four comparisons fixed before the test",
      "Results by type of search",
      "How much reading more people helps",
      "The test searches",
    ]);
    expect(html).toContain("Criteria search was tuned on ten practice searches; the other methods were hardly tuned.");
    expect(html).toContain("These only describe what happened: 1 search each are too few for a range.");
    // Haiku's row reads on, followed by its row checking only the first 50; Sonnet's checks only the first 50.
    const reviewRows = [...html.matchAll(/<th scope="row"[^>]*>([^<]*)<span[^>]*>(Keeps reading[^<]*|Checks only[^<]*)<\/span><\/th>/g)];
    expect(reviewRows.map((row) => [row[1], row[2]])).toEqual([
      ["Criteria search + AI check (Claude Haiku)", "Keeps reading until people stop fitting"],
      ["Criteria search + AI check (Claude Haiku)", "Checks only the first 50, as live search does"],
      ["Criteria search + AI check (Claude Sonnet)", "Checks only the first 50"],
    ]);
    expect(html).toContain("Reading until people stop fitting, the main way: 30 people per search on average.");
    expect(html).toContain("Checking only the first 50, as live search does: 50 people per search on average.");
  });

  it("shows what checking only the first 50 people cost, or says why it cannot", () => {
    const withCost = (costUsd: number | null) =>
      render(runOf(["full_funnel_haiku"]), {
        ...noExtras,
        recallByDepth: [{ briefId: "T1", pipeline: "full_funnel_haiku", recallByDepth: { points: [], fixed: { ...scores(50, 0.9), costUsd }, adaptive: { ...scores(30, 0.7), costUsd: 0.2 } } }],
      });
    const fixedRow = (html: string) => /Checks only the first 50, as live search does<\/span><\/th>(.*?)<\/tr>/.exec(html)?.[1] ?? "";

    const known = withCost(0.0123);
    expect(fixedRow(known)).toContain(`>${formatUsd(0.0123)}</td>`);
    expect(known).toContain("Its cost is what checking those 50 people would have cost live.");
    expect(known).toContain("Criteria search + AI check (Claude Haiku) pays the live price for everyone it read, 30 people a search on average.");
    expect(known).toContain("it reads in pages of 10 until 40 people in a row fail, up to 1,000. People never read count as not fitting.");

    const unknown = withCost(null);
    expect(fixedRow(unknown)).toMatch(/>—<\/td>$/);
    expect(unknown).toContain("and no cost: the run did not keep which person each check was about.");
  });

  it("says how many right people were within reach of the AI check beside how many it found, when the run saved it", () => {
    const run = runOf(["full_funnel_haiku"]);
    const criteriaCheck = { pageSize: 10, emptyPages: 4, depth: 1000, pipelines: {} };
    const html = render({ ...run, settings: { ...run.settings, criteriaCheck, rightInReach: { full_funnel_haiku: { T1: 11 } } } }, noExtras);
    expect(html).toContain(
      "Of the 12 people who truly fit, 11 were in the first 1,000 that Criteria search + AI check (Claude Haiku) could read and 10 ended in its first 100: " +
        "the search lost 1 before any check, the AI check 1, by stopping early or judging wrongly.",
    );
    expect(render(run, noExtras)).not.toContain("could read");
  });

  it("explains a dash for right people at the top: more right people than the 100 kept, or a run that did not keep it", () => {
    const run = runOf(["keyword"]);
    const large = { ...run, results: run.results.map((result) => ({ ...result, answerKeySize: 140 })) };
    expect(render(large, noExtras)).toContain(
      "1 search has more than 100 right people, and only each search&#x27;s first 100 results are kept, except by the AI-checked methods, which keep their whole order.",
    );
    expect(render(run, noExtras)).toContain("A dash means the run did not keep it.");
  });

  it("shows each comparison's gap, range and whether it is clear, or why it is left out", () => {
    const briefs = Array.from({ length: 30 }, (_, i) => ({ id: `T${i + 1}`, set: "test" as const, family: 1, sentence: "A brief" }));
    const run = runOf(["funnel", "hybrid"]);
    const results = briefs.flatMap((b, i) =>
      ["funnel", "hybrid"].map((pipeline) => ({ ...run.results[0], briefId: b.id, pipeline, recallAt100: pipeline === "funnel" ? 0.6 + (i % 2) / 10 : 0.5 })),
    );
    const html = render({ ...run, settings: { ...run.settings, pipelines: ["funnel", "hybrid"], briefs }, results }, noExtras);
    const figures = [...html.matchAll(/Criteria search against Hybrid search<\/p>.*?<\/div>(.*?)<\/li>/g)].map((row) =>
      [...(row[1] ?? "").matchAll(/<p[^>]*><span[^>]*>[^<]*<\/span>(?:<span[^>]*>)?([^<]*)/g)].map((figure) => figure[1]),
    );
    // scipy 1.14: ttest_rel(funnel, hybrid).confidence_interval(0.9875) is (0.1253, 0.1747).
    expect(figures).toEqual([["+15.0 points", "+12.5 points to +17.5 points", "Unlikely to be luck"]]);
    expect(html).toContain("Left out. The run stores no right people at the top for Criteria search + AI check (Claude Haiku), reading until people stop fitting on search T1.");
  });

  it("reads without Sonnet when the run left it out: still four comparisons, the fourth with its caveat, and no word of Sonnet", () => {
    const run = runOf(["keyword", "funnel", "hybrid", "full_funnel_haiku", "full_funnel_deepseek"]);
    const html = render({ ...run, settings: { ...run.settings, sonnetLeftOut: true } }, noExtras);
    expect(headings(html)).toContain("Four comparisons fixed before the test");
    expect(html).toContain("all four ranges hold together at least 95% of the time");
    expect(html.match(/<li class="grid/g)).toHaveLength(4);
    expect(html).toContain("Criteria search + AI check (DeepSeek) against Criteria search + AI check (Claude Haiku)");
    expect(html).toContain("DeepSeek V4.1 Flash also wrote the recruiter notes the checkers read");
    expect(html).not.toContain("Sonnet");
  });

  it("says how many of DeepSeek's searches ran at once after the others", () => {
    const run = runOf(["keyword", "full_funnel_haiku", "full_funnel_deepseek"]);
    const parallel = render({ ...run, settings: { ...run.settings, deepseekAtOnce: 3 } }, noExtras);
    expect(parallel).toContain(
      "The other methods ran one search at a time, with nothing beside them. Criteria search + AI check (DeepSeek) ran its searches afterwards, 3 at a time, so its time was measured under that load.",
    );
    // A run saved before searches ran at once says nothing of it.
    expect(render(run, noExtras)).not.toContain("ran afterwards");
  });

  it("says plainly that the fourth comparison was not run on a run that holds Sonnet rather than DeepSeek", () => {
    const html = render(runOf(["keyword", "funnel", "hybrid", "full_funnel_haiku", "full_funnel_sonnet"]), noExtras);
    expect(html.match(/<li class="grid/g)).toHaveLength(4);
    expect(html).toContain("Left out. This run has no Criteria search + AI check (DeepSeek), so this comparison was not run.");
  });

  it("still draws the page for a run naming a pipeline this site does not know", () => {
    const html = render(runOf(["keyword", "funnel_a"]), noExtras);
    expect(html).toContain(">funnel_a</th>");
  });

  it("shows a range end just below zero as −0.0, not as touching zero, and leaves it too close to call", () => {
    const briefs = Array.from({ length: 30 }, (_, i) => ({ id: `T${i + 1}`, set: "test" as const, family: 1, sentence: "A brief" }));
    const run = runOf(["funnel", "hybrid"]);
    // The differences alternate 0.2987 and -0.1013: the range runs from about -0.0002 to +0.1976.
    const results = briefs.flatMap((b, i) =>
      ["funnel", "hybrid"].map((pipeline) => ({ ...run.results[0], briefId: b.id, pipeline, recallAt100: pipeline === "funnel" ? (i % 2 === 0 ? 0.7987 : 0.3987) : 0.5 })),
    );
    const html = render({ ...run, settings: { ...run.settings, pipelines: ["funnel", "hybrid"], briefs }, results }, noExtras);
    const figures = [...html.matchAll(/Criteria search against Hybrid search<\/p>.*?<\/div>(.*?)<\/li>/g)].map((row) =>
      [...(row[1] ?? "").matchAll(/<p[^>]*><span[^>]*>[^<]*<\/span>(?:<span[^>]*>)?([^<]*)/g)].map((figure) => figure[1]),
    );
    expect(figures).toEqual([["+9.9 points", "−0.0 points to +19.8 points", "Too close to call"]]);
  });

  it("shows time as not measured, never as a number, for a method run through a batch service", () => {
    const html = render(runOf(["funnel_a", "funnel_b"]), { ...noExtras, batchPipelines: ["funnel_b"] });
    const rowCells = (rowName: string) =>
      [...html.matchAll(new RegExp(`<th scope="row"[^>]*>${rowName}</th>(.*?)</tr>`, "g"))].map((row) =>
        [...(row[1] ?? "").matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((cell) => cell[1]),
      );
    expect(rowCells("funnel_a")[0]?.slice(3, 4)).toEqual(["0.9 s"]);
    expect(rowCells("funnel_b")[0]?.slice(3, 4)).toEqual(["Not measured"]);
    expect(html).toContain("only live calls are timed");
  });

  it("shows how many matches were wrong, and why, only when the run was published with the reasons", () => {
    const run = runOf(["keyword", "full_funnel_haiku", "full_funnel_deepseek"]);
    const totals = { searches: 30, searchesNoneWrong: 17, accepted: 1291, acceptedWrongly: 286, rightRead: 1034, rightTurnedDown: 29 };
    const deepseek = { ...totals, accepted: 1298, acceptedWrongly: 230, rightRead: 1087, rightTurnedDown: 19, searchesNoneWrong: 21 };
    const reasons = [
      { what: "Vague words.", people: 209 },
      { what: "Too senior.", people: 77 },
    ];
    const withAccepted = (saved: NonNullable<PublishedRun["settings"]["accepted"]>) => render({ ...run, settings: { ...run.settings, accepted: saved } }, noExtras);

    const html = withAccepted({ totals: { full_funnel_haiku: totals, full_funnel_deepseek: deepseek }, reasons: { pipeline: "full_funnel_haiku", reasons } });
    const shown = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(headings(html)).toContain("How many matches were wrong");
    expect(shown).toContain(
      "Across the 30 test searches, Criteria search + AI check (Claude Haiku) accepted 1,291 people as matches. 1,005 were right and 286 were not: 22%, about 1 in 5. " +
        "In 17 of the 30 searches, nobody was wrongly accepted.",
    );
    expect(html).toContain('aria-label="1,005 right and 286 wrong, out of 1,291 accepted."');
    expect(shown).toContain("What went wrong People Vague words. 209 Too senior. 77");
    expect(shown).toContain(
      "AI check Accepted Wrong Right people turned down Criteria search + AI check (Claude Haiku) 1,291 286 29 of 1,034 Criteria search + AI check (DeepSeek) 1,298 230 19 of 1,087",
    );
    expect(shown).not.toContain("Jev");
    expect(shown).toContain("Fixing these is not in the scores above.");

    // Jev's row follows the full funnels', named by the model each check ran, with both sides of its trade.
    const jev = { pipeline: "full_funnel_haiku", totals: { ...totals, accepted: 1202, acceptedWrongly: 212, rightTurnedDown: 44, searchesNoneWrong: 26 }, wrongBySearch: { T2: 170, T7: 2, T26: 39 } };
    const criteriaCheck = {
      depth: 1000,
      pipelines: {
        full_funnel_haiku: { model: "claude-haiku-5-5" as const, effort: "medium" as const, thinking: "adaptive" as const, maxTokens: 5000 },
        full_funnel_deepseek: { model: "deepseek-ai/deepseek-v4.1-flash-1214" as const, effort: "high" as const, maxTokens: 16000, maxThinkingTokens: 12000 },
      },
    };
    const reading = { full_funnel_haiku: { searches: 30, misread: ["T2", "T4", "T26"] } };
    const settings = { ...run.settings, criteriaCheck, reading, jev, accepted: { totals: { full_funnel_haiku: totals, full_funnel_deepseek: deepseek }, reasons: { pipeline: "full_funnel_haiku", reasons } } };
    const withJev = render({ ...run, settings }, noExtras).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");
    expect(withJev).toContain("Claude Haiku 5.5 1,291 286 29 of 1,034 DeepSeek V4.1 Flash 1,298 230 19 of 1,087 Jev 1.16 1,202 212 44 of 1,034");
    expect(withJev).toContain("It is not a search method and not one of the planned comparisons.");
    expect(withJev).toContain("Jev 1.16 accepted the fewest wrong people, but turned down the most right people.");
    expect(withJev).toContain("209 of its 212 wrong are in the searches whose sentence Haiku's method misread");
    expect(withJev).toContain("no quote from the record as proof");

    expect(headings(withAccepted({ totals: { full_funnel_haiku: totals }, reasons: null }))).not.toContain("How many matches were wrong");
    expect(headings(render(run, noExtras))).not.toContain("How many matches were wrong");
  });

  it("shows the LLM evals for every stored model, in plain words, and leaves them out when none is stored", () => {
    const rate = (count: number, of: number) => ({ count, of, value: count / of, low: null, high: null });
    const judge = (name: StoredJudge["judge"], model: string, thinking: string, right: number, costUsd: number, comparisons: StoredJudge["comparisons"]): StoredJudge => {
      const split = { pairs: 474, noVerdict: 0, unprovenPasses: 0, accuracy: rate(right, 474), falsePass: rate(474 - right, 236), falseFail: rate(0, 238) };
      return { judge: name, model, settings: {}, thinking, calls: 158, outcomes: { checked: 158, refused: 0, cut_off: 0, failed: 0 }, costUsd, latencyMs: null, score: { ...split, nearMissesLetThrough: rate(2, 80), byField: {}, byEvidence: {} }, comparisons, meaning: "", caveats: [] };
    };
    const comparison = (difference: number, pValue: number) => ({ calls: 158, pairs: 474, difference, firstBetter: 0, secondBetter: 0, pValue });
    const judges = [
      judge("deepseek", "deepseek-ai/deepseek-v4.1-flash-1214", "thinking at high effort, up to 12000 thinking tokens", 464, 0.08, { haiku: comparison(0.015, 0.332), sonnet: comparison(0.049, 0.0015) }),
      judge("haiku", "claude-haiku-5-5", "adaptive thinking at medium effort, as in the criteria check", 457, 0.04, { deepseek: comparison(-0.015, 0.332), sonnet: comparison(0.034, 0.052) }),
      judge("sonnet", "claude-sonnet-5-5", "adaptive thinking at medium effort, as in the criteria check", 441, 0.3, { deepseek: comparison(-0.049, 0.0015), haiku: comparison(-0.034, 0.052) }),
    ];
    const view = shapeResults(runOf(["keyword"]), noExtras);
    const shown = (stored: StoredJudge[]) => renderToStaticMarkup(<ResultsView view={view} judges={stored} />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");

    const three = shown(judges);
    expect(three).toContain("Which AI model reads best? (LLM evals)");
    expect(three).toContain("Answering questions about a person");
    expect(three).not.toContain("Reading the sentence");
    expect(three).toContain("answered 474 yes-or-no questions whose right answers are known");
    expect(three).toContain("238 of the right answers are yes and 236 no. This is separate from the search scores above.");
    expect(three).toContain("DeepSeek V4.1 Flash high 464 of 474 (98%) 10 of 236 0 of 238 2 of 80");
    expect(three).toContain("Claude Haiku 5.5 medium 457 of 474 (96%)");
    expect(three).toContain("Claude Sonnet 5.5 medium 441 of 474 (93%)");
    expect(three).toContain("DeepSeek V4.1 Flash and Claude Haiku 5.5 are too close to call (p = 0.33).");
    expect(three).toContain("DeepSeek V4.1 Flash got more right than Claude Sonnet 5.5 (p = 0.0015).");
    expect(three).toContain("Claude Haiku 5.5 and Claude Sonnet 5.5 are too close to call (p = 0.052).");
    expect(three).toContain("Claude Sonnet 5.5, at medium thinking, cost the most and did not do better.");
    expect(three).toContain("DeepSeek V4.1 Flash also wrote the recruiter notes, so it may find them easier to read. The 14 searches behind the questions were written by AI.");

    expect(three).not.toContain("Jev");

    // Jev's row reads "none" for thinking, and its set-up, the same questions given to Haiku, and its limit are said.
    const sameQuestions = { model: "claude-haiku-5-5", thinking: "adaptive thinking at medium effort", score: { ...judge("haiku", "claude-haiku-5-5", "", 461, 0, {}).score, falseFail: rate(13, 238), falsePass: rate(0, 236) }, comparison: comparison(0.013, 0.125) };
    const jev = { ...judge("jev", "jev-1.16.0", "none", 467, 0.007, { haiku: comparison(0.021, 0.021) }), sameQuestions };
    const four = shown([...judges.map((one) => (one.judge === "haiku" ? { ...one, comparisons: { ...one.comparisons, jev: comparison(-0.021, 0.021) } } : one)), jev]);
    expect(four).toContain("Jev 1.16 none 467 of 474 (99%)");
    expect(four).toContain("Jev 1.16 only answers yes or no, with a score. Claude Sonnet 5.5, at high thinking, wrote its questions from each search");
    expect(four).toContain("So its row measures that whole set-up, not Jev 1.16 alone.");
    expect(four).toContain("Claude Haiku 5.5 given the same questions got 461 of 474 right, wrongly said yes to 0 and no to 13, so part of the gain is from the questions.");
    expect(four).toContain("Jev 1.16 and Claude Haiku 5.5 given the same questions are too close to call (p = 0.13).");
    expect(four).toContain("it gives no quote from the record as proof");
    expect(four).toContain("Jev 1.16 got more right than Claude Haiku 5.5 (p = 0.021).");

    const one = shown([judge("haiku", "claude-haiku-5-5", "adaptive thinking at medium effort", 457, 0.04, {})]);
    expect(one).toContain("Claude Haiku 5.5 medium 457 of 474");
    expect(one).not.toContain("cost the most");
    expect(one).not.toContain("recruiter notes, so it may");
    expect(shown([])).not.toContain("LLM evals");
  });

  it("shows how many sentences each method read into exactly the right requirements, only when the run saved it", () => {
    const run = runOf(["keyword", "full_funnel_haiku", "full_funnel_deepseek"]);
    const briefs = Array.from({ length: 30 }, (_, i) => ({ id: `T${i + 1}`, set: "test" as const, family: 1, sentence: `Sentence ${i + 1}` }));
    const results = briefs.flatMap((brief) => run.results.map((result) => ({ ...result, briefId: brief.id })));
    const reading = { full_funnel_haiku: { searches: 30, misread: ["T2", "T4", "T26"] }, full_funnel_deepseek: { searches: 30, misread: ["T2", "T4"] } };
    const html = render({ ...run, settings: { ...run.settings, briefs, reading }, results }, noExtras);
    const shown = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

    expect(headings(html)).toContain("Which AI model reads best? (LLM evals)");
    expect(shown).toContain("Criteria search + AI check (Claude Haiku) : 27 of 30 Misread “Sentence 2” Misread “Sentence 4” Misread “Sentence 26”");
    expect(shown).toContain("Criteria search + AI check (DeepSeek) : 28 of 30");
    expect(shown).toContain("The gap is too close to call. This checks the job requirements in full");
    expect(shown).toContain("It was worked out after the test, from its saved results.");
    expect(shown).not.toContain("Answering questions about a person");
    expect(headings(render(run, noExtras))).not.toContain("Which AI model reads best? (LLM evals)");
  });

  it("ends with what to improve next, as untested ideas", () => {
    const shown = render(runOf(["keyword"]), noExtras).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(shown).toContain("What to improve next None of these is tested or in the scores yet.");
    expect(shown).toContain("Try a stronger model for reading the sentence. Today Claude Haiku 5.5 does it at low effort.");
    expect(shown).toContain("Today it searches with the sentence as typed.");
  });

  it("says when the run searched only a sample, or was scored on practice searches", () => {
    const run = runOf(["keyword"], Array.from({ length: 200 }, (_, i) => i + 1));
    const briefs = run.settings.briefs.map((brief) => ({ ...brief, set: "dev" as const }));
    const html = render({ ...run, settings: { ...run.settings, briefs } }, noExtras);
    expect(html).toContain("It searched only 200 of the firm&#x27;s");
    expect(html).toContain("right people are counted only within the sample");
    expect(html).toContain("It was scored on the practice searches used for tuning");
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
