import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { BRIEFS } from "./briefs";
import type { Database, PipelineDatabase } from "./db";
import { embedChunks } from "./embed";
import { writeFirm } from "./firm";
import { search } from "./pipelines";
import { openTestDatabases } from "../test-helpers/test-database";
import { fixture } from "../test-helpers/test-firm";
import { fakeVoyage } from "../test-helpers/test-voyage";
import { voyageClient } from "./voyage";

describe("embedding chunks", () => {
  let owner: Kysely<Database>;
  let pipeline: Kysely<PipelineDatabase>;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ owner, pipeline, close } = await openTestDatabases());
    await writeFirm(owner, fixture, BRIEFS);
  });
  afterEach(async () => {
    await close();
  });

  const job = { name: "embed", budgetUsd: 1, log: () => {} };
  const embedRequests = (requests: { url: string }[]) => requests.filter((request) => request.url.endsWith("/embeddings")).length;

  it("picks up where a stopped run left off, and pays nothing when run again", async () => {
    const fake = fakeVoyage();
    let allowed = 1;
    const failing: typeof fetch = async (input, init) => {
      if (allowed-- <= 0) throw new Error("connection reset");
      return fake.fetch(input, init);
    };
    // The free tier plans requests of at most 9,000 tokens at 3 bytes a token, so each profile
    // padded by 20,000 bytes needs a request of its own.
    await owner
      .updateTable("visible.chunk")
      .set({ body: sql<string>`body || ${`\n${"x".repeat(20_000)}`}::text` })
      .execute();
    let clock = 0;
    const pacedFor = { tier: "free" as const, now: () => clock, sleep: async (ms: number) => void (clock += ms) };

    await expect(
      embedChunks({ db: owner, voyage: voyageClient({ fetch: failing, apiKey: "k", ledger: owner, job, ...pacedFor }), log: () => {} }, { personIds: null }),
    ).rejects.toThrow("connection reset");
    expect(embedRequests(fake.requests)).toBe(1);

    const resumed = await embedChunks({ db: owner, voyage: voyageClient({ fetch: fake.fetch, apiKey: "k", ledger: owner, job, ...pacedFor }), log: () => {} }, { personIds: null });
    expect(resumed).toMatchObject({ embedded: 3, alreadyEmbedded: 1 });
    expect(embedRequests(fake.requests)).toBe(4);

    const again = await embedChunks({ db: owner, voyage: voyageClient({ fetch: fake.fetch, apiKey: "k", ledger: owner, job, ...pacedFor }), log: () => {} }, { personIds: null });
    expect(again).toMatchObject({ embedded: 0, alreadyEmbedded: 4, costUsd: 0 });
    expect(embedRequests(fake.requests)).toBe(4);
  });

  it("embeds only the chunks of the people asked for", async () => {
    const fake = fakeVoyage();
    const voyage = voyageClient({ fetch: fake.fetch, apiKey: "k", ledger: owner, job, tier: "1" });

    const report = await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: [2, 3] });

    expect(report).toMatchObject({ embedded: 2, alreadyEmbedded: 0 });
    const sent = fake.requests.flatMap((request) => z.object({ input: z.array(z.string()) }).parse(request.body).input);
    expect(sent.map((text) => text.split(" · ")[0])).toEqual(expect.arrayContaining(["Lars Jensen", "Mei Tanaka"]));
    expect(sent).toHaveLength(2);
  });

  it("keeps a note's embedding when the note is stored again under a new chunk id", async () => {
    const body = "Amara Okafor · VP Sales · note · 2026\nOpen to relocating to London, her sister lives there.";
    await owner.insertInto("visible.chunk").values({ person_id: 1, kind: "note", note_seq: 1, body }).execute();
    const fake = fakeVoyage();
    const voyage = voyageClient({ fetch: fake.fetch, apiKey: "k", ledger: owner, job, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    await owner.deleteFrom("visible.chunk").where("kind", "=", "note").execute();
    await owner.insertInto("visible.chunk").values({ person_id: 1, kind: "note", note_seq: 1, body }).execute();

    const report = await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const result = await search(pipeline, { pipeline: "vector", query: "Open to relocating to London", limit: 10 }, { voyage });

    expect(report.embedded).toBe(0);
    expect(result.people[0]?.personId).toBe(1);
  });

  it("deletes, once everyone is embedded, the embeddings of texts no chunk holds any more", async () => {
    await owner.insertInto("visible.chunk").values({ person_id: 1, kind: "note", note_seq: 1, body: "Amara Okafor · VP Sales · note · 2026\nOpen to Lisbon." }).execute();
    const voyage = voyageClient({ fetch: fakeVoyage().fetch, apiKey: "k", ledger: owner, job, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    await owner.deleteFrom("visible.chunk").where("kind", "=", "note").execute();
    const stored = async () => (await owner.selectFrom("visible.chunk_embedding").select("body_hash").execute()).length;

    expect(await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: [1] })).toMatchObject({ removed: 0 });
    expect(await stored()).toBe(5);

    expect(await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null })).toMatchObject({ embedded: 0, removed: 1 });
    expect(await stored()).toBe(4);
  });

  it("keeps the signs of every stored embedding, and of no embedding that is gone", async () => {
    await owner.insertInto("visible.chunk").values({ person_id: 1, kind: "note", note_seq: 1, body: "Amara Okafor · VP Sales · note · 2026\nOpen to Lisbon." }).execute();
    const voyage = voyageClient({ fetch: fakeVoyage().fetch, apiKey: "k", ledger: owner, job, tier: "1" });
    const signs = async () =>
      (
        await sql<{ embedding: string; signs: string | null }>`
          select embedding.embedding::text as embedding, sign.signs::text as signs
          from visible.chunk_embedding as embedding
          full join visible.embedding_sign as sign on sign.body_hash = embedding.body_hash
        `.execute(owner)
      ).rows;
    const signsOf = (embedding: string) => z.array(z.number()).parse(JSON.parse(embedding)).map((value) => (value > 0 ? "1" : "0")).join("");

    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    expect(await signs()).toHaveLength(5);
    for (const row of await signs()) expect(row.signs).toBe(signsOf(row.embedding));

    const changed = `[${Array.from({ length: 512 }, (_, i) => (i % 3 === 0 ? 0.1 : -0.1)).join(",")}]`;
    await owner.updateTable("visible.chunk_embedding").set({ embedding: changed }).where("body_hash", "=", (await owner.selectFrom("visible.chunk_embedding").select("body_hash").executeTakeFirstOrThrow()).body_hash).execute();
    for (const row of await signs()) expect(row.signs).toBe(signsOf(row.embedding));

    await owner.deleteFrom("visible.chunk").where("kind", "=", "note").execute();
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    expect(await signs()).toHaveLength(4);
    for (const row of await signs()) expect(row.signs).toBe(signsOf(row.embedding));
  });
});
