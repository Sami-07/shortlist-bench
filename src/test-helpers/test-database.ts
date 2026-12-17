import { PGlite, type Transaction } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Kysely, PGliteDialect, PostgresAdapter, sql, type CompiledQuery, type Dialect, type Driver } from "kysely";
import { Migrator } from "kysely/migration";
import { migrations, type Database, type LiveDatabase, type PipelineDatabase, type SiteDatabase } from "../lib/db";

// PGlite cannot have Neon's lakebase_text, so tests run every migration as it is but 0017_bm25, and
// in its place this stand-in for its BM25 score, with the same signature and grant. It scores with
// Postgres's ts_rank: any score that grows with the query's words a text holds will do to test what
// is built on it. The real 0017 is tried on a database without lakebase_text in db.test.ts.
export async function migrateTestDatabase(db: Kysely<Database>): Promise<void> {
  const standIn = {
    async up(migrating: Kysely<unknown>) {
      await sql`
        create function visible.bm25_score(words tsvector, query tsvector) returns double precision
        language sql stable as $$
          select ts_rank(words, (select string_agg(format('%L', lexeme), ' | ') from unnest(tsvector_to_array(query)) as lexeme)::tsquery)::float8
        $$`.execute(migrating);
      await sql`grant execute on function visible.bm25_score(tsvector, tsvector) to bench_pipeline`.execute(migrating);
    },
  };
  const migrator = new Migrator({ db, provider: { getMigrations: async () => ({ ...migrations, "0017_bm25": standIn }) } });
  const { error } = await migrator.migrateToLatest();
  if (error) throw new Error("Test database migration failed", { cause: error });
}

// In-process Postgres with pgvector for tests, so they make no network calls.
// Pass a directory to keep the data on disk and reopen it later, as a restart would.
export async function openTestDatabase(dataDir?: string): Promise<Kysely<Database>> {
  const pglite = await PGlite.create({ dataDir, extensions: { vector } });
  const db = new Kysely<Database>({ dialect: new PGliteDialect({ pglite }) });
  await migrateTestDatabase(db);
  return db;
}

// When the connection drops: before the statement reaches the server, so nothing happens, or
// after the server ran it, so its reply is lost.
export type Cut = "before" | "after";

// A test database whose connection can be cut, failing the way pg fails when its connection
// drops. A transaction cut part way is rolled back, as the server does when its client goes.
export async function openCuttableTestDatabase(): Promise<{ db: Kysely<Database>; cut: (when: Cut, count?: number) => void; cutsLeft: () => number }> {
  const pglite = await PGlite.create({ extensions: { vector } });
  const inner = new PGliteDialect({ pglite });
  const cuts: Cut[] = [];
  const lost = () => new Error("Connection terminated unexpectedly");
  const driverOf = (driver: Driver): Driver => ({
    init: (options) => driver.init(options),
    acquireConnection: async (options) => {
      const connection = await driver.acquireConnection(options);
      return new Proxy(connection, {
        get(target, property) {
          if (property === "executeQuery") {
            return async (query: CompiledQuery) => {
              const when = cuts.shift();
              if (when === "before") throw lost();
              const result = await target.executeQuery(query);
              if (when === "after") throw lost();
              return result;
            };
          }
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
    beginTransaction: (connection, settings) => driver.beginTransaction(connection, settings),
    commitTransaction: async (connection) => {
      const when = cuts.shift();
      if (when === "before") {
        await driver.rollbackTransaction(connection);
        throw lost();
      }
      await driver.commitTransaction(connection);
      if (when === "after") throw lost();
    },
    rollbackTransaction: (connection) => driver.rollbackTransaction(connection),
    releaseConnection: (connection, options) => driver.releaseConnection(connection, options),
    destroy: (options) => driver.destroy(options),
  });
  const dialect: Dialect = {
    createAdapter: () => inner.createAdapter(),
    createDriver: () => driverOf(inner.createDriver()),
    createIntrospector: (db) => inner.createIntrospector(db),
    createQueryCompiler: () => inner.createQueryCompiler(),
  };
  const db = new Kysely<Database>({ dialect });
  await migrateTestDatabase(db);
  return { db, cut: (when, count = 1) => cuts.push(...Array.from({ length: count }, () => when)), cutsLeft: () => cuts.length };
}

// The owner connection plus the pipeline, site and live search connections. PGlite has a single
// session, so each of their queries runs in its own transaction as that role (set local role),
// which gives it exactly the privileges of the real bench_pipeline, bench_site or bench_live login.
export async function openTestDatabases(): Promise<{
  owner: Kysely<Database>;
  pipeline: Kysely<PipelineDatabase>;
  site: Kysely<SiteDatabase>;
  live: Kysely<LiveDatabase>;
  close: () => Promise<void>;
}> {
  const pglite = await PGlite.create({ extensions: { vector } });
  // Kysely lets one caller at a time use PGlite's one session. A benchmark run holds a connection
  // for its lock while the spend ledger writes through another, as two pooled connections do
  // against Postgres, so the owner login here lets its callers share the session.
  const shared = new PGliteDialect({ pglite });
  const owner = new Kysely<Database>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => shared.createDriver(),
      createIntrospector: (db) => shared.createIntrospector(db),
      createQueryCompiler: () => shared.createQueryCompiler(),
    },
  });
  await migrateTestDatabase(owner);
  const asRole = <DB>(role: "bench_pipeline" | "bench_site" | "bench_live") => {
    const inRole = <T>(run: (tx: Transaction) => Promise<T>) =>
      pglite.transaction(async (tx) => {
        await tx.exec(`set local role ${role}`);
        return run(tx);
      });
    return new Kysely<DB>({
      dialect: new PGliteDialect({
        pglite: {
          get closed() {
            return pglite.closed;
          },
          get ready() {
            return pglite.ready;
          },
          waitReady: pglite.waitReady,
          close: async () => {},
          query: (query, params, options) => inRole((tx) => tx.query(query, params, options)),
          transaction: (callback) => inRole(callback),
        },
      }),
    });
  };
  return {
    owner,
    pipeline: asRole<PipelineDatabase>("bench_pipeline"),
    site: asRole<SiteDatabase>("bench_site"),
    live: asRole<LiveDatabase>("bench_live"),
    close: () => owner.destroy(),
  };
}
