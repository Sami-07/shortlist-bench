import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Kysely, PGliteDialect, sql } from "kysely";
import { Migrator } from "kysely/migration";
import { describe, expect, it } from "vitest";
import { migrateToLatest, migrations, type Database } from "./db";
import { PROVIDER_CAP_USD } from "./spend";
import { migrateTestDatabase, openTestDatabases } from "../test-helpers/test-database";

const RESERVE_SPEND = "reserve_spend('anthropic', 'job', 'model', 0.01, 15, 1)";
type Limits = { total_usd: number; day_usd: number; anthropic_cap_usd: number };

describe("database permissions", () => {
  it("gives Supabase's Data API roles no access to anything this project creates", async () => {
    const pglite = await PGlite.create({ extensions: { vector } });
    // What a Supabase project sets up before any migration: the API roles, and default grants on
    // everything created in the public schema.
    await pglite.exec(`
      create role anon nologin;
      create role authenticated nologin;
      grant usage on schema public to anon, authenticated;
      alter default privileges in schema public grant all on tables to anon, authenticated;
      alter default privileges in schema public grant all on sequences to anon, authenticated;
      alter default privileges in schema public grant all on functions to anon, authenticated;
    `);
    const db = new Kysely<Database>({ dialect: new PGliteDialect({ pglite }) });
    await migrateTestDatabase(db);

    for (const role of ["anon", "authenticated"]) {
      for (const statement of [
        "select * from spend",
        "insert into spend (provider, job, model, reserved_usd) values ('anthropic', 'x', 'y', 1)",
        `select * from ${RESERVE_SPEND}`,
        "select * from live.reserve_spend('anthropic', 'model', 0.01)",
        "select live.settle_spend(1, 0)",
        "select * from live.access_key",
        "select * from live.start_search('\\x00', 'query')",
        "select * from kysely_migration",
        "select * from hidden.seat",
        "select * from visible.person",
        "select * from bench.run",
      ]) {
        const attempt = pglite.transaction(async (tx) => {
          await tx.exec(`set local role ${role}`);
          await tx.query(statement);
        });
        await expect(attempt, `${role}: ${statement}`).rejects.toMatchObject({ code: "42501" });
      }
    }
    await db.destroy();
  });

  it("lets the site read stored runs but not hidden facts, the visible record or the spend ledger", async () => {
    const { site, close } = await openTestDatabases();

    await expect(sql`select * from bench.run`.execute(site)).resolves.toMatchObject({ rows: [] });
    for (const table of ["hidden.seat", "hidden.answer_key", "visible.person", "public.spend"]) {
      await expect(sql`select * from ${sql.table(table)}`.execute(site), table).rejects.toMatchObject({ code: "42501" });
    }
    await expect(sql`select * from ${sql.raw(RESERVE_SPEND)}`.execute(site)).rejects.toMatchObject({ code: "42501" });
    await close();
  });

  it("does not let a pipeline read stored runs or the spend ledger", async () => {
    const { pipeline, close } = await openTestDatabases();

    for (const table of ["bench.run", "bench.result", "public.spend"]) {
      await expect(sql`select * from ${sql.table(table)}`.execute(pipeline), table).rejects.toMatchObject({ code: "42501" });
    }
    await close();
  });

  it("does not let live search read or write any table: not hidden facts, the visible record, stored runs, the spend ledger or the keys", async () => {
    const { live, close } = await openTestDatabases();

    for (const table of ["hidden.seat", "visible.person", "visible.chunk", "bench.run", "bench.example", "public.spend", "live.access_key", "live.search"]) {
      await expect(sql`select * from ${sql.table(table)}`.execute(live), table).rejects.toMatchObject({ code: "42501" });
    }
    for (const statement of [
      sql`insert into live.access_key (label, key_hash) values ('mine', '\\x00')`,
      sql`update live.access_key set active = true`,
      sql`update live.search set cost_usd = 0`,
      sql`update spend set cost_usd = 0`,
    ]) {
      await expect(statement.execute(live)).rejects.toMatchObject({ code: "42501" });
    }
    await close();
  });

  it("does not let live search's login call the owner's ledger functions or choose its own limits", async () => {
    const { live, close } = await openTestDatabases();

    for (const statement of [
      sql`select * from reserve_spend('anthropic', 'bench', 'model', -5, null, 100)`,
      sql`insert into spend (provider, job, model, reserved_usd) values ('anthropic', 'live-search', 'model', -5)`,
      sql`select * from live.limits()`,
    ]) {
      await expect(statement.execute(live)).rejects.toMatchObject({ code: "42501" });
    }
    await close();
  });

  it("lets live search's login reserve only a real amount for a provider it uses, and always as live search's job", async () => {
    const { owner, live, close } = await openTestDatabases();

    for (const [provider, amount] of [
      ["anthropic", -5],
      ["anthropic", Number.NaN],
      ["anthropic", Number.POSITIVE_INFINITY],
      ["anthropic", null],
      ["deepseek", 0.01],
      [null, 0.01],
    ] as const) {
      await expect(sql`select * from live.reserve_spend(${provider}, 'model', ${amount})`.execute(live), `${provider} ${amount}`).rejects.toThrow();
    }
    const { rows } = await sql<{ reservation_id: number }>`select * from live.reserve_spend('voyage', 'rerank-3', 0.02)`.execute(live);

    expect(await owner.selectFrom("spend").select(["id", "provider", "job", "model", "reserved_usd"]).execute()).toEqual([
      { id: rows[0]?.reservation_id, provider: "voyage", job: "live-search", model: "rerank-3", reserved_usd: 0.02 },
    ]);
    await close();
  });

  it("holds live search to the budgets and the Anthropic cap the database sets, whatever its login asks", async () => {
    const { owner, live, close } = await openTestDatabases();
    const limits = (await sql<Limits>`select * from live.limits()`.execute(owner)).rows[0];
    if (!limits) throw new Error("live.limits() returned no row");
    const spend = (job: string, usd: number, createdAt = new Date()) =>
      owner.insertInto("spend").values({ provider: "anthropic", job, model: "m", reserved_usd: usd, cost_usd: usd, created_at: createdAt }).execute();
    const refusal = async () =>
      (await sql<{ refusal: string | null }>`select * from live.reserve_spend('anthropic', 'm', 0.1)`.execute(live)).rows[0]?.refusal;

    expect(limits.anthropic_cap_usd).toBe(PROVIDER_CAP_USD.anthropic);
    await spend("live-search", limits.day_usd - 0.05);
    expect(await refusal()).toBe("day");
    await owner.updateTable("spend").set({ created_at: new Date(Date.now() - 24 * 60 * 60 * 1000) }).execute();
    await spend("live-search", limits.total_usd - limits.day_usd, new Date(Date.now() - 24 * 60 * 60 * 1000));
    expect(await refusal()).toBe("total");
    await owner.deleteFrom("spend").execute();
    await spend("bench", limits.anthropic_cap_usd - 0.05);
    expect(await refusal()).toBe("provider_cap");
    await close();
  });

  it("lets live search's login settle only its own open reservations, at a real cost", async () => {
    const { owner, live, close } = await openTestDatabases();
    const reserve = (job: string) =>
      owner.insertInto("spend").values({ provider: "anthropic", job, model: "m", reserved_usd: 0.1 }).returning("id").executeTakeFirstOrThrow();
    const settle = (id: number, usd: number) => sql`select live.settle_spend(${id}, ${usd})`.execute(live);
    const benchCall = await reserve("bench");
    const liveCall = await reserve("live-search");

    await expect(settle(benchCall.id, 0)).rejects.toThrow("Live search has no open reservation");
    await expect(settle(liveCall.id, -1)).rejects.toMatchObject({ code: "23514" });
    await settle(liveCall.id, 0.02);
    await settle(liveCall.id, 0.02);
    await expect(settle(liveCall.id, 0)).rejects.toThrow("Live search has no open reservation");
    expect(await owner.selectFrom("spend").select(["job", "cost_usd"]).orderBy("id").execute()).toEqual([
      { job: "bench", cost_usd: null },
      { job: "live-search", cost_usd: 0.02 },
    ]);
    await close();
  });

  it("keeps every amount in the spend ledger a real, non-negative number of dollars, whoever writes it", async () => {
    const { owner, close } = await openTestDatabases();

    const amounts: [number, number | null][] = [
      [-0.01, null],
      [Number.NaN, null],
      [Number.POSITIVE_INFINITY, null],
      [0.1, -0.01],
      [0.1, Number.NaN],
    ];
    for (const [reserved, cost] of amounts) {
      const insert = owner.insertInto("spend").values({ provider: "anthropic", job: "bench", model: "m", reserved_usd: reserved, cost_usd: cost }).execute();
      await expect(insert, `${reserved} ${cost}`).rejects.toMatchObject({ code: "23514" });
    }
    await close();
  });

  it("does not let a pipeline or PUBLIC call a function added to the visible schema until it is granted", async () => {
    const { owner, pipeline, close } = await openTestDatabases();
    await sql`
      create function visible.count_seats() returns bigint language sql security definer
      as 'select count(*) from hidden.seat'`.execute(owner);

    await expect(sql`select visible.count_seats()`.execute(pipeline)).rejects.toMatchObject({ code: "42501" });
    const { rows } = await sql<{ allowed: boolean }>`
      select has_function_privilege('public', 'visible.count_seats()', 'execute') as allowed`.execute(owner);
    expect(rows).toEqual([{ allowed: false }]);

    await sql`grant execute on function visible.count_seats() to bench_pipeline`.execute(owner);
    await expect(sql`select visible.count_seats() as seats`.execute(pipeline)).resolves.toMatchObject({ rows: [{ seats: 0 }] });
    await close();
  });

  it("runs every search function in the visible schema with the caller's rights, so a pipeline still sees only the visible record", async () => {
    const { owner, close } = await openTestDatabases();

    const { rows } = await sql<{ name: string; definer: boolean }>`
      select proname as name, prosecdef as definer from pg_proc where pronamespace = 'visible'::regnamespace order by proname
    `.execute(owner);

    expect(rows).toEqual([
      { name: "bm25_score", definer: false },
      { name: "fill_chunk_search", definer: false },
      { name: "fill_embedding_sign", definer: false },
      { name: "hybrid_people", definer: false },
      { name: "keyword_people", definer: false },
      { name: "vector_people", definer: false },
    ]);
    await close();
  });

  it("refuses to migrate a database without lakebase_text, so Keyword can rank with nothing but BM25", async () => {
    const db = new Kysely<Database>({ dialect: new PGliteDialect({ pglite: await PGlite.create({ extensions: { vector } }) }) });

    await expect(migrateToLatest(db)).rejects.toMatchObject({ cause: { message: expect.stringContaining('"lakebase_text"') } });
    await db.destroy();
  });

  it("gives every embedding stored before migration 0015 its signs, and every one stored after", async () => {
    const pglite = await PGlite.create({ extensions: { vector } });
    const db = new Kysely<Database>({ dialect: new PGliteDialect({ pglite }) });
    const before = Object.fromEntries(Object.entries(migrations).filter(([name]) => name < "0015"));
    const { error } = await new Migrator({ db, provider: { getMigrations: async () => before } }).migrateToLatest();
    if (error) throw new Error("Migrating to 0014 failed", { cause: error });
    const embedding = (first: number) => `[${[first, ...new Array<number>(511).fill(-1)].join(",")}]`;
    await db.insertInto("visible.chunk_embedding").values({ body_hash: Buffer.alloc(32, 1), embedding: embedding(1) }).execute();

    await migrateTestDatabase(db);
    await db.insertInto("visible.chunk_embedding").values({ body_hash: Buffer.alloc(32, 2), embedding: embedding(-1) }).execute();

    const signs = await db.selectFrom("visible.embedding_sign").select([sql<string>`encode(body_hash, 'hex')`.as("hash"), sql<string>`signs::text`.as("signs")]).orderBy("body_hash").execute();
    expect(signs).toEqual([
      { hash: "01".repeat(32), signs: `1${"0".repeat(511)}` },
      { hash: "02".repeat(32), signs: "0".repeat(512) },
    ]);
    await db.destroy();
  });
});
