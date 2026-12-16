import nextEnv from "@next/env";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { BRIEFS } from "../src/lib/briefs";
import { REVIEWS } from "../src/lib/full-funnel";
import { CHECK_SETTINGS, liveChecker } from "../src/lib/criteria-check";
import { connectDatabase, type PipelineDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { EXAMPLE_BRIEFS, makeExamples } from "../src/lib/examples";
import { queryParser } from "../src/lib/funnel-criteria";
import { jobSpentUsd, usd } from "../src/lib/spend";
import { isVoyageTier, voyageClient } from "../src/lib/voyage";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm examples --budget D [--voyage-tier free|1]\n" +
  `  Runs ${EXAMPLE_BRIEFS.join(", ")} through the full funnel on Haiku and stores them as the Search page's examples,\n` +
  "  in place of the stored ones, only if every search succeeds.\n" +
  "  --budget       the most the examples job may spend in total, across all its runs, on Anthropic and Voyage\n" +
  "  --voyage-tier  the Voyage account's rate-limit tier: free (no payment method, the default) or 1";
const { values } = parseArgs({
  options: {
    budget: { type: "string" },
    "voyage-tier": { type: "string", default: "free" },
  },
});
const budget = Number(values.budget ?? 0);
const tier = values["voyage-tier"];
if (!(budget > 0) || !isVoyageTier(tier)) {
  console.error(usage);
  process.exit(1);
}
const briefs = EXAMPLE_BRIEFS.map((id) => {
  const brief = BRIEFS.find((known) => known.id === id);
  if (!brief) throw new Error(`There is no brief ${id}`);
  return brief;
});

const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
const voyageKey = readProviderEnv("voyage", process.env);
const anthropicKey = readProviderEnv("anthropic", process.env);
if (!ownerUrl.ok || !pipelineUrl.ok || !voyageKey.ok || !anthropicKey.ok) {
  for (const env of [ownerUrl, pipelineUrl, voyageKey, anthropicKey]) if (!env.ok) console.error(env.problem);
  if (!pipelineUrl.ok) console.error("PIPELINE_DATABASE_URL is written by pnpm db:logins.");
  process.exit(1);
}

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const commit = `${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") ? "-dirty" : ""}`;

const owner = connectDatabase(ownerUrl.value);
const pipeline = connectDatabase<PipelineDatabase>(pipelineUrl.value);
try {
  // One job for every paid call, so the budget caps the whole command. Each example's line below
  // carries the running total, so the ledger's line per call is left out.
  const job = { name: "examples", budgetUsd: budget, log: console.log, quiet: true };
  const voyage = voyageClient({ fetch, apiKey: voyageKey.value, ledger: owner, job, tier });
  const parse = queryParser({ fetch, apiKey: anthropicKey.value, ledger: owner, job });
  const checker = liveChecker({ fetch, apiKey: anthropicKey.value, ledger: owner, job, settings: CHECK_SETTINGS.haiku });
  const before = await jobSpentUsd(owner, job.name);
  console.log(
    `Making ${briefs.length} examples, each checking up to ${REVIEWS.fixed.depth} people on ${CHECK_SETTINGS.haiku.model}. ` +
      `The examples job has spent ${usd(before)} of its $${budget.toFixed(2)} budget.`,
  );
  const searchDeps = { voyage, parse, checkers: { full_funnel_haiku: checker } };
  // Printed whether or not the examples were stored, since a failed run has spent money too.
  const spentLine = async () => console.log(`This run spent ${usd((await jobSpentUsd(owner, job.name)) - before)}, warm-up and failed calls included.`);
  await makeExamples({ owner, pipeline, searchDeps }, { briefs, commit, madeAt: new Date() }, console.log).finally(spentLine);
  console.log(`Stored ${briefs.length} examples from commit ${commit}.`);
} finally {
  await Promise.all([owner.destroy(), pipeline.destroy()]);
}
