import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { readExamples, replaceExamples, type StoredExample } from "./examples";
import { openTestDatabases } from "./test-database";

// A stored example as the examples command saves it, for one person checked against one criterion.
const exampleOf = (briefId: string): StoredExample => ({
  briefId,
  family: 2,
  sentence: "sales leaders open to moving to Singapore",
  pipeline: "funnel_haiku",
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
        results: [{ pass: true, quote: "would move to Singapore", source: { kind: "note", date: "2025-03-02" }, unproven: false }],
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

  it("can be read by the site's login but not by a pipeline's", async () => {
    const { pipeline, site, close } = await openTestDatabases();

    await expect(sql`select * from bench.example`.execute(site)).resolves.toMatchObject({ rows: [] });
    await expect(sql`select * from bench.example`.execute(pipeline)).rejects.toMatchObject({ code: "42501" });
    await close();
  });
});
