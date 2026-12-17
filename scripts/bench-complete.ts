import nextEnv from "@next/env";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { completeRun, planCompletion, planLines, SWEEP_DEPTHS } from "../src/lib/bench-complete";
import { connectDatabase, type PipelineDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { readStoredFirm } from "../src/lib/firm";
import { saveMissesAfterRun } from "../src/lib/misses";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm bench:complete <run id> --budget D [--depth 300|500|1000] [--without-sonnet] [--plan]\n" +
  "  Completes a finished run by the batch API, at half price: Haiku on the people adaptive review did not read,\n" +
  "  down to --depth (default 300) on every brief, and Sonnet on the first 50 people of each brief.\n" +
  "  --without-sonnet  leaves Sonnet out of the run; none of the test plan's comparisons uses it\n" +
  "  --budget  the most completing this run may spend on Anthropic in total, across all tries (ledger job bench-complete-<run id>)\n" +
  "  --plan    prints what it would check and what that may cost, and refuses as the run would, at no cost";
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    budget: { type: "string" },
    depth: { type: "string", default: "300" },
    "without-sonnet": { type: "boolean", default: false },
    plan: { type: "boolean", default: false },
  },
});
const runId = Number(positionals[0]);
const budget = Number(values.budget);
const depth = Number(values.depth);
if (positionals.length !== 1 || !Number.isInteger(runId) || !(budget > 0) || !SWEEP_DEPTHS.some((known) => known === depth)) {
  console.error(usage);
  process.exit(1);
}

const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
if (!ownerUrl.ok || !pipelineUrl.ok) {
  for (const env of [ownerUrl, pipelineUrl]) if (!env.ok) console.error(env.problem);
  process.exit(1);
}

// The checks must send the prompt the run's live checks sent, so this must be the run's own code.
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const commit = `${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") ? "-dirty" : ""}`;

const owner = connectDatabase(ownerUrl.value);
const pipeline = connectDatabase<PipelineDatabase>(pipelineUrl.value);
try {
  // Every batch's state and raw replies stay here, in a folder git ignores, so a run of this that
  // stops picks up its batches by their ids.
  // Each run has its own ledger job, so the ledger shows which batches belong to it.
  const job = { name: `bench-complete-${runId}`, budgetUsd: budget, log: console.log, quiet: true };
  const options = { depth, commit, folder: `.checks/bench-run-${runId}`, job, withoutSonnet: values["without-sonnet"] };
  if (values.plan) {
    const plan = await planCompletion({ owner, pipeline }, runId, options);
    for (const line of planLines(plan)) console.log(line);
    if (plan.problem) {
      console.error(plan.problem);
      process.exitCode = 1;
    }
  } else {
    const apiKey = readProviderEnv("anthropic", process.env);
    if (!apiKey.ok) throw new Error(apiKey.problem);
    const firm = await readStoredFirm(owner);
    await completeRun({ owner, pipeline }, runId, { ...options, fetch, apiKey: apiKey.value, hidden: firm });
    const missesSaved = await saveMissesAfterRun({ owner, pipeline }, runId, firm, console.log);
    console.log(`Run ${runId} is complete. Write 1 to 4 findings in a JSON file, then publish it with: pnpm bench:publish ${runId} --findings <file>`);
    if (!missesSaved) process.exitCode = 1;
  }
} finally {
  await Promise.all([owner.destroy(), pipeline.destroy()]);
}
