import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import { CHECK_SETTINGS, type CriteriaChecker } from "./criteria-check";
import { embedChunks } from "./embed";
import { EXAMPLE_BRIEFS, makeExamples, readExamples, replaceExamples, showPeople, StoredExample } from "./examples";
import { writeFirm } from "./firm";
import type { QueryParser } from "./funnel-criteria";
import type { CheckOutcome } from "./search-detail";
import { openTestDatabases } from "./test-database";
import { fixture } from "./test-firm";
import { fakeVoyage } from "./test-voyage";
import { voyageClient } from "./voyage";

// A stored example as the examples command saves it, for one person checked against one criterion.
const exampleOf = (briefId: string): StoredExample => ({
  briefId,
  family: 2,
  sentence: "sales leaders open to moving to Singapore",
  pipeline: "full_funnel_haiku",
  detail: {
    criteria: [{ kind: "semantic", field: "relocation", value: ["Singapore"], mustHave: true }],
    lanes: { structured: [], notes: [7] },
    checked: [
      {
        personId: 7,
        rank: 1,
        rerankScore: 0.8,
        outcome: "checked",
        problem: null,
        results: [{ pass: true, quote: "would move to Singapore", source: { kind: "note", date: "2025-03-02" }, partId: "note 1", unproven: false }],
        passesMustHaves: true,
      },
    ],
  },
  people: [
    {
      personId: 7,
      name: "Amara Okafor",
      headline: "VP Sales at Umber Digital",
      parts: [{ id: "note 1", evidence: { kind: "note", date: "2025-03-02" }, heading: "a recruiter's note written on 2025-03-02", text: "Said she would move to Singapore." }],
    },
  ],
  latencyMs: 4_200,
  usage: [{ provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 900, outputTokens: 120, costUsd: 0.0015, latencyMs: 900, excludedMs: 0 }],
  madeAt: "2026-12-17T08:00:00.000Z",
  commit: "abc1234",
});

describe("the people an example shows", () => {
  const checkedAt = (personId: number, rank: number) => ({
    personId,
    rank,
    rerankScore: 0.5,
    outcome: "checked" as const,
    problem: null,
    results: [],
    passesMustHaves: false,
  });

  it("are in the order of the final ranking, each with their whole visible record read through the pipeline login", async () => {
    const { owner, pipeline, close } = await openTestDatabases();
    await writeFirm(owner, fixture, BRIEFS);

    const shown = await showPeople(pipeline, [checkedAt(3, 3), checkedAt(2, 1), checkedAt(4, 2)]);

    expect(shown.map((person) => person.personId)).toEqual([2, 4, 3]);
    expect(shown[0]).toMatchObject({ personId: 2, name: "Lars Jensen", headline: "Head of Engineering at Garnet Systems" });
    expect(shown[0]?.parts.map((part) => part.id)).toEqual(["profile"]);
    await close();
  });

  it("hold none of the hidden facts the visible record lacks", async () => {
    const { owner, pipeline, close } = await openTestDatabases();
    await writeFirm(owner, fixture, BRIEFS);

    const [lars] = await showPeople(pipeline, [checkedAt(2, 1)]);

    // Garnet Systems is truly a Series C company with $50-100M revenue; its visible record has neither.
    expect(JSON.stringify(lars)).toContain("Garnet Systems");
    expect(JSON.stringify(lars)).not.toMatch(/Series C|\$50-100M/);
    await close();
  });
});

describe("stored example searches", () => {
  it("are read back by the site in the order they were saved", async () => {
    const { owner, site, close } = await openTestDatabases();
    await replaceExamples(owner, [exampleOf("D3"), exampleOf("D1")]);

    const examples = await readExamples(site);

    expect(examples.map((example) => example.briefId)).toEqual(["D3", "D1"]);
    expect(examples[0]).toEqual(exampleOf("D3"));
    await close();
  });

  it("are replaced as a whole set, so the site never sees old and new examples mixed", async () => {
    const { owner, site, close } = await openTestDatabases();
    await replaceExamples(owner, [exampleOf("D3"), exampleOf("D1")]);

    await replaceExamples(owner, [exampleOf("D5")]);

    expect((await readExamples(site)).map((example) => example.briefId)).toEqual(["D5"]);
    await close();
  });

  it("keep the set they had when saving a new set fails part way", async () => {
    const { owner, site, close } = await openTestDatabases();
    await replaceExamples(owner, [exampleOf("D3")]);

    await expect(replaceExamples(owner, [exampleOf("D5"), exampleOf("D5")])).rejects.toThrow();

    expect((await readExamples(site)).map((example) => example.briefId)).toEqual(["D3"]);
    await close();
  });

  it("come only from the full funnel on Haiku, never from a pipeline that checks nobody", () => {
    expect(StoredExample.safeParse(exampleOf("D3")).success).toBe(true);
    expect(StoredExample.safeParse({ ...exampleOf("D3"), pipeline: "funnel" }).success).toBe(false);
    expect(StoredExample.safeParse({ ...exampleOf("D3"), pipeline: "full_funnel_sonnet" }).success).toBe(false);
  });

  it("can be read by the site's login but not by a pipeline's", async () => {
    const { pipeline, site, close } = await openTestDatabases();

    await expect(sql`select * from bench.example`.execute(site)).resolves.toMatchObject({ rows: [] });
    await expect(sql`select * from bench.example`.execute(pipeline)).rejects.toMatchObject({ code: "42501" });
    await close();
  });
});

describe("making the example searches", () => {
  const briefs = BRIEFS.filter((brief) => EXAMPLE_BRIEFS.includes(brief.id));
  const plan = { briefs, commit: "abc1234", madeAt: new Date("2026-12-17T08:00:00.000Z") };

  // The fixture firm, embedded, with a query parser that reads every sentence as one fintech
  // must-have, failing on the sentence given, and a checker that gives every person this outcome.
  const setUp = async ({ failOn = null, outcome = "checked" }: { failOn?: string | null; outcome?: CheckOutcome } = {}) => {
    const databases = await openTestDatabases();
    await writeFirm(databases.owner, fixture, BRIEFS);
    const job = { name: "examples", budgetUsd: 1, log: () => {} };
    const voyage = voyageClient({ fetch: fakeVoyage().fetch, apiKey: "k", ledger: databases.owner, job, tier: "1" });
    await embedChunks({ db: databases.owner, voyage, log: () => {} }, { personIds: null });
    const parsed: string[] = [];
    const parse: QueryParser = async (query) => {
      parsed.push(query);
      if (query === failOn) throw new Error("Anthropic answered HTTP 529");
      return {
        criteria: [{ kind: "structured", field: "industry", value: ["fintech"], mustHave: true }],
        call: { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 100, costUsd: 0.00025, latencyMs: 800, excludedMs: 0 },
      };
    };
    const checker: CriteriaChecker = {
      settings: CHECK_SETTINGS.haiku,
      check: async (_query, criteria, records) => ({
        checks: records.map((record) => ({
          personId: record.personId,
          outcome,
          problem: outcome === "checked" ? null : "no answer: the connection was reset",
          results: outcome === "checked" ? criteria.map(() => ({ pass: false, quote: null, source: null, partId: null, unproven: false })) : [],
        })),
        calls: [],
        latencyMs: 1,
      }),
    };
    const deps = { owner: databases.owner, pipeline: databases.pipeline, searchDeps: { voyage, parse, checkers: { full_funnel_haiku: checker } } };
    return { ...databases, deps, parsed };
  };

  it("come from six dev briefs, one from each family", () => {
    expect(briefs.map((brief) => brief.id)).toEqual(EXAMPLE_BRIEFS);
    expect(briefs.every((brief) => brief.set === "dev")).toBe(true);
    expect(new Set(briefs.map((brief) => brief.family)).size).toBe(6);
  });

  it("run each brief through the full funnel on Haiku and save them all, in order, with none of the hidden facts", async () => {
    const { deps, site, close } = await setUp();

    await makeExamples(deps, plan, () => {});

    const stored = await readExamples(site);
    expect(stored.map((example) => [example.briefId, example.pipeline, example.commit])).toEqual(EXAMPLE_BRIEFS.map((id) => [id, "full_funnel_haiku", "abc1234"]));
    expect(stored[0]?.people.map((person) => person.name).toSorted()).toEqual(["Amara Okafor", "Lars Jensen", "Mei Tanaka", "Rosa Silva"]);
    const saved = JSON.stringify(stored);
    for (const brief of briefs) expect(saved).not.toContain(JSON.stringify(brief.rule));
    // Hidden facts the visible record lacks: Umber Digital's seed stage, Garnet Systems' Series C
    // stage and revenue, and every person's pay and availability.
    expect(saved).not.toMatch(/Seed|payFromK|settled|relocatesTo/);
    const lars = stored[0]?.people.find((person) => person.name === "Lars Jensen");
    expect(JSON.stringify(lars)).toContain("Garnet Systems");
    expect(JSON.stringify(lars)).not.toMatch(/Series C|\$50-100M/);
    await close();
  });

  it("save nothing and search no further when one search fails, so the page keeps the set it had", async () => {
    const third = briefs[2];
    if (!third) throw new Error("There are fewer than three example briefs");
    const { deps, site, parsed, close } = await setUp({ failOn: third.sentence });
    await replaceExamples(deps.owner, [exampleOf("D3")]);

    await expect(makeExamples(deps, plan, () => {})).rejects.toThrow(`The search for ${third.id} failed, so no example was saved`);

    // The untimed warm-up search, then the first three briefs.
    expect(parsed).toHaveLength(4);
    expect((await readExamples(site)).map((example) => example.briefId)).toEqual(["D3"]);
    await close();
  });

  it("save nothing when the criteria check failed for anyone", async () => {
    const { deps, site, parsed, close } = await setUp({ outcome: "failed" });

    await expect(makeExamples(deps, plan, () => {})).rejects.toThrow(/The criteria check failed for \d+ people of D1 \(no answer: the connection was reset\)/);

    expect(parsed).toHaveLength(2);
    expect(await readExamples(site)).toEqual([]);
    await close();
  });

  it("refuse to start from a working tree with uncommitted changes", async () => {
    const { deps, parsed, close } = await setUp();

    await expect(makeExamples(deps, { ...plan, commit: "abc1234-dirty" }, () => {})).rejects.toThrow("uncommitted changes");

    expect(parsed).toEqual([]);
    await close();
  });
});
