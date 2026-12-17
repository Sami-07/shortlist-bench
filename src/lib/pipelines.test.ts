import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import type { Database, PipelineDatabase } from "./db";
import { generateFirm, writeFirm } from "./firm";
import { embedChunks } from "./embed";
import { search } from "./pipelines";
import { openTestDatabases } from "../test-helpers/test-database";
import { fixture } from "../test-helpers/test-firm";
import { fakeVoyage } from "../test-helpers/test-voyage";
import { voyageClient, type Voyage } from "./voyage";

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

  const job = { name: "test", budgetUsd: 1, log: () => {} };
  const connectVoyage = (): Voyage => voyageClient({ fetch: fakeVoyage().fetch, apiKey: "test-key", ledger: owner, job, tier: "1" });
  // Amara Okafor lives in New York, and only a note says she would move to London.
  const addRelocationNote = () =>
    owner
      .insertInto("visible.chunk")
      .values({ person_id: 1, kind: "note", note_seq: 1, body: "Amara Okafor · VP Sales · note · 2026\nOpen to relocating to London, her sister lives there." })
      .execute();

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

  it("Keyword reads a plural of a word in capitals as the word, so VPs finds the VPs, within the people asked for", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    const ids = async (query: string, people?: number[]) =>
      (await search(pipeline, { pipeline: "keyword", query, limit: 10, people })).people.map((person) => person.personId);

    expect(await ids("VPs")).toEqual([1, 3]);
    expect(await ids("VPs")).toEqual(await ids("VP"));
    expect(await ids("VPs", [3, 4])).toEqual([3]);
  });

  it("returns at most the requested number of people, with timing and usage", async () => {
    await writeFirm(owner, fixture, BRIEFS);

    const result = await search(pipeline, { pipeline: "keyword", query: T1_SENTENCE, limit: 2 });

    expect(result.people).toHaveLength(2);
    expect(result.latencyMs).toBeGreaterThan(0);
    expect(result.usage).toEqual({ costUsd: 0, calls: [] });
  });

  it("Vector finds a fact that only a note holds, which a strict filter on the structured fields misses", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    await addRelocationNote();
    const voyage = connectVoyage();
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });

    const result = await search(pipeline, { pipeline: "vector", query: "Open to relocating to London", limit: 10 }, { voyage });
    const strict = await pipeline.selectFrom("visible.person").select("id").where("location", "=", "London").execute();

    expect(result.people[0]?.personId).toBe(1);
    expect(strict).toEqual([]);
  });

  it("Vector scores a person by their best chunk alone, however many of their chunks match", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    const note = "Wants to lead a platform team next";
    await owner
      .insertInto("visible.chunk")
      .values([
        { person_id: 2, kind: "note", note_seq: 1, body: note },
        { person_id: 2, kind: "note", note_seq: 2, body: note },
        { person_id: 4, kind: "note", note_seq: 1, body: note },
      ])
      .execute();
    const voyage = connectVoyage();
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });

    const result = await search(pipeline, { pipeline: "vector", query: note, limit: 10 }, { voyage });

    expect(result.people.slice(0, 2).map((person) => person.personId)).toEqual([2, 4]);
    expect(result.people[0]?.score).toBeCloseTo(1.0, 2);
    expect(result.people[1]?.score).toBeCloseTo(1.0, 2);
  });

  it("Vector finds the people whose chunks are nearest the query among more chunks than it scores in full, with or without a filter", async () => {
    // 1,975 people with four random chunks each, then 100 with one chunk close to the query, stored
    // last: 8,000 chunks, of which Vector scores 6,000 in full.
    await sql`select setseed(0.42)`.execute(owner);
    const query = (await sql<{ embedding: string }>`select (select array_agg(random() - 0.5) from generate_series(1, 512))::real[]::extensions.halfvec::text as embedding`.execute(owner)).rows[0]?.embedding;
    await sql`insert into visible.person (id, name, headline, location) select id, 'Person ' || id, 'Headline', 'Berlin' from generate_series(1, 2075) as id`.execute(owner);
    await sql`
      insert into visible.chunk (person_id, kind, note_seq, body)
      select person, 'note', seq, 'Note ' || seq || ' on person ' || person from generate_series(1, 1975) as person, generate_series(1, 4) as seq`.execute(owner);
    await sql`
      insert into visible.chunk_embedding (body_hash, embedding)
      select chunk.body_hash, (select array_agg(random() - 0.5) from generate_series(1, 512) where chunk.chunk_id > 0)::real[]::extensions.halfvec
      from visible.chunk_search as chunk`.execute(owner);
    await sql`insert into visible.chunk (person_id, kind, note_seq, body) select person, 'note', 1, 'Note on person ' || person from generate_series(1976, 2075) as person`.execute(owner);
    await sql`
      insert into visible.chunk_embedding (body_hash, embedding)
      select chunk.body_hash, (
        select array_agg(value + 0.3 * (random() - 0.5)) from unnest(${query}::extensions.halfvec::real[]) as value where chunk.chunk_id > 0
      )::real[]::extensions.halfvec
      from visible.chunk_search as chunk where chunk.person_id > 1975`.execute(owner);
    const everyChunk = (people: number[] | null) =>
      sql<{ person_id: number; score: number }>`
        select chunk.person_id, max(1 - (embedding.embedding operator(extensions.<=>) ${query}::extensions.halfvec))::float8 as score
        from visible.chunk_search as chunk
        join visible.chunk_embedding as embedding on embedding.body_hash = chunk.body_hash
        where ${people}::integer[] is null or chunk.person_id = any(${people}::integer[])
        group by chunk.person_id
        order by score desc, chunk.person_id
        limit 100`.execute(owner);
    const vector = (people: number[] | null) =>
      sql<{ person_id: number; score: number }>`select * from visible.vector_people(${query}::extensions.halfvec, ${people}::integer[], 100)`.execute(pipeline);

    // The filter holds 100 people with random chunks, which a search of everyone would mostly not score.
    for (const people of [null, Array.from({ length: 100 }, (_, i) => 19 * i + 1)]) {
      const expected = (await everyChunk(people)).rows;
      const found = (await vector(people)).rows;
      expect(found.map((row) => row.person_id)).toEqual(expected.map((row) => row.person_id));
      found.forEach((row, i) => expect(row.score).toBeCloseTo(expected[i]?.score ?? 0, 9));
    }
    expect((await vector(null)).rows.every((row) => row.person_id > 1975)).toBe(true);
  });

  it("Vector returns the same people however its embeddings are stored, when more chunks tie on their signs than it scores in full", async () => {
    // Every number of every embedding is positive, as is every one of the query's, so the 6,001
    // chunks tie in the first step and one of them is not scored in full.
    await sql`select setseed(0.42)`.execute(owner);
    await sql`insert into visible.person (id, name, headline, location) select id, 'Person ' || id, 'Headline', 'Berlin' from generate_series(1, 6001) as id`.execute(owner);
    await sql`insert into visible.chunk (person_id, kind, note_seq, body) select person, 'note', 1, 'Note on person ' || person from generate_series(1, 6001) as person`.execute(owner);
    await sql`
      insert into visible.chunk_embedding (body_hash, embedding)
      select chunk.body_hash, (select array_agg(0.01 + random()) from generate_series(1, 512) where chunk.chunk_id > 0)::real[]::extensions.halfvec
      from visible.chunk_search as chunk`.execute(owner);
    const query = `[${new Array<number>(512).fill(1).join(",")}]`;
    const vector = async () =>
      (await sql<{ person_id: number }>`select person_id from visible.vector_people(${query}::extensions.halfvec, null, 6001)`.execute(pipeline)).rows.map((row) => row.person_id);

    const before = await vector();
    // Storing the first embedding again stores its signs again, after all the others.
    await sql`update visible.chunk_embedding set embedding = embedding where body_hash = (select body_hash from visible.embedding_sign order by ctid limit 1)`.execute(owner);

    expect(before).toHaveLength(6000);
    expect(await vector()).toEqual(before);
  });

  it("searches a person's notes as they stand after the notes are stored again", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    await addRelocationNote();
    await owner.deleteFrom("visible.chunk").where("person_id", "=", 1).where("kind", "=", "note").execute();
    await owner
      .insertInto("visible.chunk")
      .values({ person_id: 1, kind: "note", note_seq: 1, body: "Amara Okafor · VP Sales · note · 2026\nWould consider Lisbon for the right role." })
      .execute();
    const voyage = connectVoyage();
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });

    const ids = (result: { people: { personId: number }[] }) => result.people.map((person) => person.personId);
    expect(ids(await search(pipeline, { pipeline: "keyword", query: "relocating", limit: 10 }))).toEqual([]);
    expect(ids(await search(pipeline, { pipeline: "keyword", query: "Lisbon", limit: 10 }))).toEqual([1]);
    const vector = await search(pipeline, { pipeline: "vector", query: "Would consider Lisbon", limit: 10 }, { voyage });
    expect(ids(vector)[0]).toBe(1);
  });

  it("searches a chunk as it stands after its text is changed in place", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    await addRelocationNote();
    await owner.updateTable("visible.chunk").set({ body: "Amara Okafor · VP Sales · note · 2026\nWould consider Lisbon for the right role." }).where("kind", "=", "note").execute();
    const voyage = connectVoyage();
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });

    const ids = (result: { people: { personId: number }[] }) => result.people.map((person) => person.personId);
    expect(ids(await search(pipeline, { pipeline: "keyword", query: "relocating", limit: 10 }))).toEqual([]);
    expect(ids(await search(pipeline, { pipeline: "keyword", query: "Lisbon", limit: 10 }))).toEqual([1]);
    const vector = await search(pipeline, { pipeline: "vector", query: "Would consider Lisbon", limit: 10 }, { voyage });
    expect(ids(vector)[0]).toBe(1);
  });

  it("Hybrid fuses Keyword's and Vector's rankings of people with reciprocal rank fusion", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    await addRelocationNote();
    const voyage = connectVoyage();
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const query = "Open to relocating to London";

    const keyword = await search(pipeline, { pipeline: "keyword", query, limit: 10 });
    const vector = await search(pipeline, { pipeline: "vector", query, limit: 10 }, { voyage });
    const hybrid = await search(pipeline, { pipeline: "hybrid", query, limit: 10 }, { voyage });

    const ids = (result: typeof hybrid) => result.people.map((person) => person.personId);
    expect(ids(keyword)[0]).toBe(1);
    expect(ids(vector)[0]).toBe(1);
    expect(hybrid.people[0]).toEqual({ personId: 1, score: expect.closeTo(1 / 61 + 1 / 61, 9) });
    const vectorOnly = ids(vector).filter((id) => !ids(keyword).includes(id));
    expect(vectorOnly.length).toBeGreaterThan(0);
    for (const id of vectorOnly) {
      const score = hybrid.people.find((person) => person.personId === id)?.score;
      expect(score).toBeCloseTo(1 / (60 + ids(vector).indexOf(id) + 1), 9);
    }
  });

  it("Hybrid + rerank reorders Hybrid's top people by the reranker's reading of each whole record", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    // Hybrid ties Lars and Rosa and keeps Lars first. Only Rosa's whole record, profile and note
    // together, holds every word of the query, which is what the stand-in reranker scores.
    await owner
      .insertInto("visible.chunk")
      .values([
        { person_id: 2, kind: "note", note_seq: 1, body: "Lars Jensen · Head of Engineering · note · 2026\nRelocating the London office: London, London, London." },
        { person_id: 4, kind: "note", note_seq: 1, body: "Rosa Silva · Director of Marketing · note · 2026\nWould consider relocating, maybe London." },
      ])
      .execute();
    const fake = fakeVoyage();
    const voyage = voyageClient({ fetch: fake.fetch, apiKey: "test-key", ledger: owner, job, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const query = "relocating marketing to London";

    const hybrid = await search(pipeline, { pipeline: "hybrid", query, limit: 10 }, { voyage });
    const reranked = await search(pipeline, { pipeline: "hybrid_rerank", query, limit: 10 }, { voyage });

    expect(hybrid.people.map((person) => person.personId)).toEqual([2, 4, 1, 3]);
    expect(reranked.people.map((person) => person.personId)).toEqual([4, 2, 1, 3]);
    expect(reranked.people[0]?.score).toBe(1);
    const sent = fake.requests.at(-1)?.body;
    expect(sent).toMatchObject({ query, model: "rerank-3" });
    expect(JSON.stringify(sent)).toContain("Location: New York\\nWork history:\\nDirector of Marketing, Umber Digital");
  });

  it("times a search without our pacing, the spend ledger, or a request Voyage refused with 429 and the wait after it", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    await embedChunks({ db: owner, voyage: connectVoyage(), log: () => {} }, { personIds: null });
    const fake = fakeVoyage();
    let clock = 0;
    // Each attempt takes 200 ms; the fourth is refused with 429, as Voyage sends it, with no retry-after.
    let attempts = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      clock += 200;
      return ++attempts === 4 ? new Response("", { status: 429 }) : fake.fetch(input, init);
    };
    const slowLedger = owner.withPlugin({ transformQuery: ({ node }) => node, transformResult: async ({ result }) => ((clock += 50), result) });
    const voyage = voyageClient({ fetch, apiKey: "k", ledger: slowLedger, job, tier: "free", now: () => clock, sleep: async (ms) => void (clock += ms) });
    // Uses up the free tier's 3 requests a minute, so the search's first call waits for the next minute.
    for (const text of ["one", "two", "three"]) await voyage.embed([text], "query");

    const result = await search(pipeline, { pipeline: "hybrid_rerank", query: T1_SENTENCE, limit: 10 }, { voyage, clock: () => clock });

    // Two answers of 200 ms; the database takes no time by this clock.
    expect(result.usage.calls.map((call) => call.latencyMs)).toEqual([200, 200]);
    expect(result.latencyMs).toBe(400);
  });

  it("records the tokens, cost and time of every paid call, and the same calls in the spend ledger", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    const voyage = connectVoyage();
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const before = await owner.selectFrom("spend").select(["model", "cost_usd"]).where("job", "=", job.name).execute();

    const result = await search(pipeline, { pipeline: "hybrid_rerank", query: T1_SENTENCE, limit: 10 }, { voyage });

    const call = { provider: "voyage", inputTokens: expect.any(Number), outputTokens: 0, costUsd: expect.any(Number), latencyMs: expect.any(Number), excludedMs: expect.any(Number) };
    expect(result.usage.calls).toEqual([
      { ...call, model: "voyage-4" },
      { ...call, model: "rerank-3" },
    ]);
    for (const made of result.usage.calls) {
      expect(made.inputTokens).toBeGreaterThan(0);
      expect(made.costUsd).toBeCloseTo((made.inputTokens * (made.model === "voyage-4" ? 0.06 : 0.05)) / 1e6, 12);
    }
    expect(result.usage.costUsd).toBeCloseTo(result.usage.calls.reduce((sum, made) => sum + made.costUsd, 0), 12);
    const after = await owner.selectFrom("spend").select(["model", "cost_usd"]).where("job", "=", job.name).execute();
    expect(after.slice(before.length)).toEqual(result.usage.calls.map((made) => ({ model: made.model, cost_usd: made.costUsd })));
  });
});
