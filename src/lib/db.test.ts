import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Kysely, PGliteDialect, sql } from "kysely";
import { describe, expect, it } from "vitest";
import { migrateToLatest, type Database } from "./db";
import { openTestDatabases } from "./test-database";

const RESERVE_SPEND = "reserve_spend('anthropic', 'job', 'model', 0.01, 15, 1, null)";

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
    await migrateToLatest(db);

    for (const role of ["anon", "authenticated"]) {
      for (const statement of [
        "select * from spend",
        "insert into spend (provider, job, model, reserved_usd) values ('anthropic', 'x', 'y', 1)",
        `select * from ${RESERVE_SPEND}`,
        "select settle_spend(1, 0)",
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
      { name: "fill_chunk_search", definer: false },
      { name: "hybrid_people", definer: false },
      { name: "keyword_people", definer: false },
      { name: "vector_people", definer: false },
    ]);
    await close();
  });
});
