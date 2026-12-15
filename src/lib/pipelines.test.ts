import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import type { Database, PipelineDatabase } from "./db";
import { generateFirm, writeFirm } from "./firm";
import { search } from "./pipelines";
import { openTestDatabases } from "./test-database";
import { fixture } from "./test-firm";

const T1_SENTENCE = "Was VP Engineering at a Series B fintech between 2019 and 2022";

describe("pipelines", () => {
  let owner: Kysely<Database>;
  let pipeline: Kysely<PipelineDatabase>;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ owner, pipeline, close } = await openTestDatabases());
  });
  afterEach(async () => {
    await close();
  });

  it("cannot read hidden facts or answer keys through the connection they search with", async () => {
    await writeFirm(owner, generateFirm({ seed: 1, size: 20, briefs: BRIEFS }), BRIEFS);

    for (const table of [
      "hidden.seat",
      "hidden.company",
      "hidden.answer_key",
      "hidden.firm",
      "hidden.person",
      "hidden.search",
      "hidden.candidacy",
      "hidden.note_plan",
    ]) {
      await expect(sql`select * from ${sql.table(table)}`.execute(pipeline)).rejects.toMatchObject({ code: "42501" });
    }
    const visible = await sql<{ count: number }>`select count(*)::int as count from visible.person`.execute(pipeline);
    expect(visible.rows[0]?.count).toBe(20);
  });

  it("Keyword ranks people by how much of the sentence their profile matches, without needing every word", async () => {
    await writeFirm(owner, fixture, BRIEFS);

    const result = await search(pipeline, { pipeline: "keyword", query: T1_SENTENCE, limit: 100 });

    expect(result.people.map((person) => person.personId)).toEqual([3, 2, 1]);
    expect(result.pipeline).toBe("keyword");
  });

  it("Keyword scores a person by their best chunk plus a small bonus for each other matching chunk", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    const before = await search(pipeline, { pipeline: "keyword", query: "Head of Engineering", limit: 10 });
    await owner
      .insertInto("visible.chunk")
      .values({ person_id: 2, kind: "note", note_seq: 1, body: "Lars Jensen · Head of Engineering · note · 2026\nStrong engineering lead." })
      .execute();

    const after = await search(pipeline, { pipeline: "keyword", query: "Head of Engineering", limit: 10 });

    const score = (result: typeof before, id: number) => result.people.find((person) => person.personId === id)?.score ?? 0;
    expect(score(after, 2)).toBeGreaterThan(score(before, 2));
    expect(score(after, 2)).toBeLessThan(score(before, 2) * 1.5);
  });

  it("returns at most the requested number of people, with timing and usage", async () => {
    await writeFirm(owner, fixture, BRIEFS);

    const result = await search(pipeline, { pipeline: "keyword", query: T1_SENTENCE, limit: 2 });

    expect(result.people).toHaveLength(2);
    expect(result.latencyMs).toBeGreaterThan(0);
    expect(result.usage).toEqual({ costUsd: 0, calls: [] });
  });
});
