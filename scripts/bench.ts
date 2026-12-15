import nextEnv from "@next/env";
import { execFileSync } from "node:child_process";
import { runBenchmark } from "../src/lib/bench";
import { BRIEFS } from "../src/lib/briefs";
import { connectDatabase, type PipelineDatabase } from "../src/lib/db";
import { readDatabaseUrl } from "../src/lib/env";
import { PIPELINE_NAMES } from "../src/lib/pipelines";

nextEnv.loadEnvConfig(process.cwd(), true);

const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
if (!ownerUrl.ok || !pipelineUrl.ok) {
  for (const url of [ownerUrl, pipelineUrl]) if (!url.ok) console.error(url.problem);
  console.error("PIPELINE_DATABASE_URL is written by pnpm db:logins.");
  process.exit(1);
}

// The run records the code it ran, so any saved score can be traced back to it.
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const commit = `${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") ? "-dirty" : ""}`;

const owner = connectDatabase(ownerUrl.value);
const pipeline = connectDatabase<PipelineDatabase>(pipelineUrl.value);
try {
  const runId = await runBenchmark({ owner, pipeline }, { briefs: BRIEFS, pipelines: [...PIPELINE_NAMES], commit }, console.log);
  console.log(`Saved run ${runId}. Publish it with: pnpm bench:publish ${runId}`);
} finally {
  await Promise.all([owner.destroy(), pipeline.destroy()]);
}
