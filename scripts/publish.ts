import nextEnv from "@next/env";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { publishRun } from "../src/lib/bench";
import { connectDatabase } from "../src/lib/db";
import { readStoredFirm } from "../src/lib/firm";
import { readDatabaseUrl } from "../src/lib/env";
import { FindingsFile } from "../src/lib/results";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm bench:publish <run id> [--findings <file>]\n" +
  '  --findings  a JSON file written by hand from the run, stored with it: 1 to 4 findings, each { "title": "...", "body": "..." },\n' +
  '              or { "findings": [...], "wronglyAccepted": { "pipeline": "...", "reasons": [{ "what": "...", "people": 0 }] } }';
const { values, positionals } = parseArgs({ allowPositionals: true, options: { findings: { type: "string" } } });
const runId = Number(positionals[0]);
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
if (positionals.length !== 1 || !Number.isInteger(runId) || !databaseUrl.ok) {
  console.error(databaseUrl.ok ? usage : databaseUrl.problem);
  process.exit(1);
}
const file = values.findings === undefined ? undefined : FindingsFile.parse(JSON.parse(await readFile(values.findings, "utf8")));
const findings = file === undefined || Array.isArray(file) ? file : file.findings;
const wronglyAccepted = file === undefined || Array.isArray(file) ? undefined : file.wronglyAccepted;

const db = connectDatabase(databaseUrl.value);
try {
  // The hidden facts, to work out which searches each full funnel read into the wrong must-haves.
  const hidden = await readStoredFirm(db);
  await publishRun(db, runId, { findings, wronglyAccepted, hidden });
  console.log(
    `Run ${runId} is now the published run${findings ? `, with ${findings.length} findings` : ""}` +
      `${wronglyAccepted ? ` and ${wronglyAccepted.reasons.length} reasons for wrong accepts` : ""}.`,
  );
} finally {
  await db.destroy();
}
