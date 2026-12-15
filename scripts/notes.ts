import nextEnv from "@next/env";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BRIEFS } from "../src/lib/briefs";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { notesSample } from "../src/lib/notes";
import { runNotesJob } from "../src/lib/notes-job";
import { usd } from "../src/lib/spend";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm notes (--sample | --all | --people 3,5,8) --budget <dollars> [--rewrite]\n" +
  "  --sample   the 200 people the owner reads first\n" +
  "  --all      everyone in the firm\n" +
  "  --budget   the most the notes job may spend in total, across all its runs\n" +
  "  --rewrite  also write again the chosen people whose notes came from an older prompt";
const { values } = parseArgs({
  options: {
    sample: { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    people: { type: "string" },
    budget: { type: "string" },
    rewrite: { type: "boolean", default: false },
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

const db = connectDatabase(databaseUrl.value);
try {
  const stored = await db.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirst();
  if (!stored) throw new Error("The database holds no firm; run pnpm generate first");
  const firm = generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS });
  const personIds = values.sample ? notesSample(firm, BRIEFS) : values.all ? firm.people.map((person) => person.id) : listed;
  // The raw responses are paid for and kept out of git and the database. The note chunks can be
  // rebuilt from them at no cost by running the same command again.
  const rawDir = join(process.cwd(), ".notes", `seed-${stored.seed}`);
  console.log(`Writing notes for ${personIds.length} people; raw responses go to ${rawDir}`);
  const report = await runNotesJob(
    { db, firm, fetch, apiKey: hive.value, rawDir, job: { name: "notes", budgetUsd: budget, log: console.log } },
    { personIds, rewrite: values.rewrite },
  );
  console.log(
    `Wrote ${report.written.length} people, rebuilt ${report.rebuilt.length} from raw responses, ` +
      `${report.unchanged} already in place.`,
  );
  if (report.lostReplies > 0) {
    console.log(`${report.lostReplies} calls never returned a saved reply; each may have been billed and is counted at its maximum.`);
  }
  for (const failure of report.failed) console.log(`FAILED person ${failure.personId}: ${failure.problems.join("; ")}`);
  if (report.stale.length > 0) {
    console.log(`${report.stale.length} people have notes written from facts that have since changed: ${report.stale.join(", ")}. Run with --rewrite to write them again.`);
  }
  const spent = await db
    .selectFrom("spend")
    .select((eb) => eb.fn.sum<number>(eb.fn.coalesce("cost_usd", "reserved_usd")).as("total"))
    .where("job", "=", "notes")
    .executeTakeFirstOrThrow();
  console.log(`The notes job has spent ${usd(Number(spent.total ?? 0))} in total.`);
  process.exitCode = report.failed.length > 0 || report.stale.length > 0 ? 1 : 0;
} finally {
  await db.destroy();
}
