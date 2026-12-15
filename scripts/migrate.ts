import nextEnv from "@next/env";
import { connectDatabase, migrateToLatest } from "../src/lib/db";
import { readProviderEnv } from "../src/lib/env";

nextEnv.loadEnvConfig(process.cwd(), true);

const databaseEnv = readProviderEnv("supabase", process.env);
if (!databaseEnv.ok) {
  console.error(databaseEnv.problem);
  process.exit(1);
}

const db = connectDatabase(databaseEnv.value);
try {
  await migrateToLatest(db);
  console.log("Database is up to date.");
} finally {
  await db.destroy();
}
