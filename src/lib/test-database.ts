import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Kysely, PGliteDialect } from "kysely";
import { migrateToLatest, type Database } from "./db";

// In-process Postgres with pgvector for tests, so they make no network calls.
// Pass a directory to keep the data on disk and reopen it later, as a restart would.
export async function openTestDatabase(dataDir?: string): Promise<Kysely<Database>> {
  const pglite = await PGlite.create({ dataDir, extensions: { vector } });
  const db = new Kysely<Database>({ dialect: new PGliteDialect({ pglite }) });
  await migrateToLatest(db);
  return db;
}
