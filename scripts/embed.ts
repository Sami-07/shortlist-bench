import nextEnv from "@next/env";
import { parseArgs } from "node:util";
import { BRIEFS } from "../src/lib/briefs";
import { connectDatabase } from "../src/lib/db";
import { embedChunks } from "../src/lib/embed";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { notesSample } from "../src/lib/notes-job";
import { jobSpentUsd, usd } from "../src/lib/spend";
import { isVoyageTier, voyageClient } from "../src/lib/voyage";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm embed (--sample | --all | --people 3,5,8) --budget <dollars> [--voyage-tier free|1]\n" +
  "  --sample       the chunks of the 200 people of the notes sample\n" +
  "  --all          every chunk in the database\n" +
  "  --budget       the most the embed job may spend in total, across all its runs, at list price\n" +
  "  --voyage-tier  the Voyage account's rate-limit tier: free (no payment method, the default) or 1";
const { values } = parseArgs({
  options: {
    sample: { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    people: { type: "string" },
    budget: { type: "string" },
    "voyage-tier": { type: "string", default: "free" },
  },
});
const budget = Number(values.budget);
const tier = values["voyage-tier"];
const chosen = [values.sample, values.all, values.people !== undefined].filter(Boolean).length;
const listed = values.people?.split(",").map(Number) ?? [];
if (chosen !== 1 || !(budget > 0) || !isVoyageTier(tier) || listed.some((id) => !Number.isInteger(id) || id < 1)) {
  console.error(usage);
  process.exit(1);
}
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
const voyageKey = readProviderEnv("voyage", process.env);
if (!databaseUrl.ok || !voyageKey.ok) {
  for (const env of [databaseUrl, voyageKey]) if (!env.ok) console.error(env.problem);
  process.exit(1);
}

const db = connectDatabase(databaseUrl.value, { connectionTimeoutMillis: 15_000, keepAlive: true });
try {
  let personIds: number[] | null = values.all ? null : listed;
  if (values.sample) {
    const stored = await db.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirstOrThrow();
    personIds = notesSample(generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS }), BRIEFS);
  }
  const job = { name: "embed", budgetUsd: budget, log: console.log, quiet: true };
  const voyage = voyageClient({ fetch, apiKey: voyageKey.value, ledger: db, job, tier });
  const report = await embedChunks({ db, voyage, log: console.log }, { personIds });
  console.log(
    `Embedded ${report.embedded} texts, ${report.tokens} tokens, ${usd(report.costUsd)} at list price; ` +
      `the embed job has spent ${usd(await jobSpentUsd(db, job.name))} in all.`,
  );
  if (personIds === null) console.log(`Deleted ${report.removed} embeddings of texts no chunk holds any more.`);
} finally {
  await db.destroy();
}
