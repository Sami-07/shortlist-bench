import { PGlite, type Transaction } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Kysely, PGliteDialect } from "kysely";
import { migrateToLatest, type Database, type PipelineDatabase, type SiteDatabase } from "./db";

// In-process Postgres with pgvector for tests, so they make no network calls.
// Pass a directory to keep the data on disk and reopen it later, as a restart would.
export async function openTestDatabase(dataDir?: string): Promise<Kysely<Database>> {
  const pglite = await PGlite.create({ dataDir, extensions: { vector } });
  const db = new Kysely<Database>({ dialect: new PGliteDialect({ pglite }) });
  await migrateToLatest(db);
  return db;
}

// The owner connection plus the pipeline and site connections. PGlite has a single session, so
// each pipeline or site query runs in its own transaction as that role (set local role), which
// gives it exactly the privileges of the real bench_pipeline or bench_site login.
export async function openTestDatabases(): Promise<{
  owner: Kysely<Database>;
  pipeline: Kysely<PipelineDatabase>;
  site: Kysely<SiteDatabase>;
  close: () => Promise<void>;
}> {
  const pglite = await PGlite.create({ extensions: { vector } });
  const owner = new Kysely<Database>({ dialect: new PGliteDialect({ pglite }) });
  await migrateToLatest(owner);
  const asRole = <DB>(role: "bench_pipeline" | "bench_site") => {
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
    close: () => owner.destroy(),
  };
}
