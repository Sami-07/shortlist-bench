import nextEnv from "@next/env";
import { publishRun } from "../src/lib/bench";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl } from "../src/lib/env";

nextEnv.loadEnvConfig(process.cwd(), true);

const runId = Number(process.argv[2]);
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
if (!Number.isInteger(runId) || !databaseUrl.ok) {
  console.error(databaseUrl.ok ? "Usage: pnpm bench:publish <run id>" : databaseUrl.problem);
  process.exit(1);
}

const db = connectDatabase(databaseUrl.value);
try {
  await publishRun(db, runId);
  console.log(`Run ${runId} is now the published run.`);
} finally {
  await db.destroy();
}
