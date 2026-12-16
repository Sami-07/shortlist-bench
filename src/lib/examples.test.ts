import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import { readExamples, replaceExamples, showPeople, StoredExample } from "./examples";
import { writeFirm } from "./firm";
import { openTestDatabases } from "./test-database";
import { fixture } from "./test-firm";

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
