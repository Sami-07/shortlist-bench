import nextEnv from "@next/env";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BRIEFS } from "../src/lib/briefs";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { notesSample, runNotesJob } from "../src/lib/notes-job";
import { jobSpentUsd, usd } from "../src/lib/spend";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm notes (--sample | --all | --people 3,5,8) --budget <dollars> [--rewrite] [--failed]\n" +
  "  --sample   the 200 people the owner reads first\n" +
  "  --all      everyone in the firm\n" +
  "  --budget   the most the notes job may spend in total, across all its runs\n" +
  "  --rewrite  also write again the chosen people whose notes came from an older prompt, or no longer pass the word scan\n" +
  "  --failed   give the chosen people who used up their latest round of ten writes without being accepted one\n" +
  "             more round of ten, after checking their saved writes again with the current checks";
const { values } = parseArgs({
  options: {
    sample: { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    people: { type: "string" },
    budget: { type: "string" },
    rewrite: { type: "boolean", default: false },
    failed: { type: "boolean", default: false },
  },
});
const budget = Number(values.budget);
const chosen = [values.sample, values.all, values.people !== undefined].filter(Boolean).length;
const listed = values.people?.split(",").map(Number) ?? [];
if (chosen !== 1 || !(budget > 0) || listed.some((id) => !Number.isInteger(id) || id < 1)) {
  console.error(usage);
  process.exit(1);
}
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
const hive = readProviderEnv("deepseek", process.env);
if (!databaseUrl.ok || !hive.ok) {
  for (const env of [databaseUrl, hive]) if (!env.ok) console.error(env.problem);
  process.exit(1);
}

// A query on a connection that has gone quiet fails instead of waiting for ever, so the job can
// try it again on a new one.
const db = connectDatabase(databaseUrl.value, {
  connectionTimeoutMillis: 15_000,
  keepAlive: true,
  statement_timeout: 120_000,
});
try {
  const stored = await db.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirst();
  if (!stored) throw new Error("The database holds no firm; run pnpm generate first");
  const firm = generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS });
  const personIds = values.sample ? notesSample(firm, BRIEFS) : values.all ? firm.people.map((person) => person.id) : listed;
  // The raw responses are paid for and kept out of git and the database. Running the same
  // command again rebuilds the note chunks from them at no cost.
  const rawDir = join(process.cwd(), ".notes", `seed-${stored.seed}`);
  console.log(`Writing notes for ${personIds.length} people; raw responses go to ${rawDir}`);
  const report = await runNotesJob(
    { db, firm, fetch, apiKey: hive.value, rawDir, job: { name: "notes", budgetUsd: budget, log: console.log } },
    { personIds, rewrite: values.rewrite, retryFailed: values.failed },
  );
  console.log(
    `Wrote ${report.written.length} people, rebuilt ${report.rebuilt.length} from raw responses, ` +
      `${report.unchanged} already in place.`,
  );
  if (report.unansweredCalls > 0) {
    console.log(`${report.unansweredCalls} calls got no reply, or a 408, 429 or 5xx; each may have been billed and is counted at its maximum.`);
  }
  for (const failure of report.failed) console.log(`FAILED person ${failure.personId}: ${failure.problems.join("; ")}`);
  const retryable = report.failed.filter((failure) => failure.retryable).map((failure) => failure.personId);
  if (retryable.length > 0) console.log(`Run the same command with --failed to give the ${retryable.length} people who used up their latest ten writes another round of ten: ${retryable.join(", ")}.`);
  if (report.stale.length > 0) {
    console.log(`${report.stale.length} people have notes written from facts that have since changed: ${report.stale.join(", ")}. Run with --rewrite to write them again.`);
  }
  if (report.reordered) console.log("This run went through everyone, so all stored note chunks were stored again in person order.");
  console.log(`The notes job has spent ${usd(await jobSpentUsd(db, "notes"))} in total.`);
  if (report.stopped) {
    console.log(`STOPPED before going through everyone: ${report.stopped.message}`);
    if (report.stopped.cause !== undefined) console.log(`Cause: ${report.stopped.cause instanceof Error ? report.stopped.cause.message : String(report.stopped.cause)}`);
    console.log("Running the same command again carries on where this run stopped, without paying again for anything already paid for.");
  }
  process.exitCode = report.stopped || report.failed.length > 0 || report.stale.length > 0 ? 1 : 0;
} finally {
  await db.destroy();
}
