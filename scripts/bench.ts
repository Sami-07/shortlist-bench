import nextEnv from "@next/env";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { runBenchmark } from "../src/lib/bench";
import { BRIEFS } from "../src/lib/briefs";
import { connectDatabase, type PipelineDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { queryParser } from "../src/lib/funnel-criteria";
import { notesSample } from "../src/lib/notes-job";
import { PIPELINE_NAMES, type PipelineName } from "../src/lib/pipelines";
import { jobSpentUsd, usd } from "../src/lib/spend";
import { isVoyageTier, voyageClient } from "../src/lib/voyage";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm bench [--set dev|test] [--family N] [--pipeline keyword,vector,...] [--sample] [--budget D] [--parse-budget D] [--voyage-tier free|1]\n" +
  `  --pipeline     one or more of ${PIPELINE_NAMES.join(", ")} (default: all)\n` +
  "  --sample       search only the 200 people of the notes sample, and score against their part of each answer key\n" +
  "  --budget       the most the bench may spend in total, across all its runs; needed when a pipeline calls Voyage\n" +
  "  --parse-budget the most the funnel's query parsing may spend on Anthropic in total, across all runs; needed for the funnel\n" +
  "  --voyage-tier  the Voyage account's rate-limit tier: free (no payment method, the default) or 1";
const { values } = parseArgs({
  options: {
    set: { type: "string" },
    family: { type: "string" },
    pipeline: { type: "string" },
    sample: { type: "boolean", default: false },
    budget: { type: "string" },
    "parse-budget": { type: "string" },
    "voyage-tier": { type: "string", default: "free" },
  },
});
const isPipeline = (name: string): name is PipelineName => PIPELINE_NAMES.some((known) => known === name);
const requested = values.pipeline?.split(",") ?? [...PIPELINE_NAMES];
const pipelines = requested.filter(isPipeline);
const family = values.family === undefined ? null : Number(values.family);
const tier = values["voyage-tier"];
const budget = Number(values.budget ?? 0);
const paid = pipelines.some((name) => name !== "keyword");
const parsing = pipelines.includes("funnel");
const parseBudget = Number(values["parse-budget"] ?? 0);
const briefs = BRIEFS.filter((brief) => (values.set === undefined || brief.set === values.set) && (family === null || brief.family === family));
if (
  pipelines.length !== requested.length ||
  (values.set !== undefined && values.set !== "dev" && values.set !== "test") ||
  (family !== null && !BRIEFS.some((brief) => brief.family === family)) ||
  !isVoyageTier(tier) ||
  !(budget >= 0) ||
  (paid && !(budget > 0)) ||
  (parsing && !(parseBudget > 0)) ||
  briefs.length === 0
) {
  console.error(usage);
  process.exit(1);
}

const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
const voyageKey = paid ? readProviderEnv("voyage", process.env) : null;
const anthropicKey = parsing ? readProviderEnv("anthropic", process.env) : null;
if (!ownerUrl.ok || !pipelineUrl.ok || voyageKey?.ok === false || anthropicKey?.ok === false) {
  for (const env of [ownerUrl, pipelineUrl, voyageKey, anthropicKey]) if (env && !env.ok) console.error(env.problem);
  if (!pipelineUrl.ok) console.error("PIPELINE_DATABASE_URL is written by pnpm db:logins.");
  process.exit(1);
}

// The run records the code it ran, so any saved score can be traced back to it.
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const commit = `${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") ? "-dirty" : ""}`;

const owner = connectDatabase(ownerUrl.value);
const pipeline = connectDatabase<PipelineDatabase>(pipelineUrl.value);
try {
  let people: number[] | null = null;
  if (values.sample) {
    const stored = await owner.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirstOrThrow();
    people = notesSample(generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS }), BRIEFS);
    console.log(`Searching only the ${people.length} people of the notes sample.`);
  }
  // Each line the run prints carries its running total, so the ledger's line per call is left out.
  const job = { name: "bench", budgetUsd: budget, log: console.log, quiet: true };
  const voyage = voyageKey?.ok ? voyageClient({ fetch, apiKey: voyageKey.value, ledger: owner, job, tier }) : undefined;
  // Parsing has its own job, so its Anthropic spend has its own budget in the ledger.
  const parseJob = { name: "funnel-parse", budgetUsd: parseBudget, log: console.log, quiet: true };
  const parse = anthropicKey?.ok ? queryParser({ fetch, apiKey: anthropicKey.value, ledger: owner, job: parseJob }) : undefined;
  const runId = await runBenchmark({ owner, pipeline, voyage, parse }, { briefs, pipelines, commit, people }, console.log);
  console.log(`Saved run ${runId}. The bench job has spent ${usd(await jobSpentUsd(owner, job.name))} in all. Publish it with: pnpm bench:publish ${runId}`);
} finally {
  await Promise.all([owner.destroy(), pipeline.destroy()]);
}
