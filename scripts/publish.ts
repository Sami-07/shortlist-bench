import nextEnv from "@next/env";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { publishRun } from "../src/lib/bench";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl } from "../src/lib/env";
import { Findings } from "../src/lib/results";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm bench:publish <run id> [--findings <file>]\n" +
  '  --findings  a JSON file of 1 to 4 findings, each { "title": "...", "body": "..." }, written by hand from the run, stored with it';
const { values, positionals } = parseArgs({ allowPositionals: true, options: { findings: { type: "string" } } });
const runId = Number(positionals[0]);
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
if (positionals.length !== 1 || !Number.isInteger(runId) || !databaseUrl.ok) {
  console.error(databaseUrl.ok ? usage : databaseUrl.problem);
  process.exit(1);
}
const findings = values.findings === undefined ? undefined : Findings.parse(JSON.parse(await readFile(values.findings, "utf8")));

const db = connectDatabase(databaseUrl.value);
try {
  await publishRun(db, runId, { findings });
  console.log(`Run ${runId} is now the published run${findings ? `, with ${findings.length} findings` : ""}.`);
} finally {
  await db.destroy();
}
