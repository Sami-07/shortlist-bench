import nextEnv from "@next/env";
import { BRIEFS } from "../src/lib/briefs";
import { connectDatabase, type PipelineDatabase } from "../src/lib/db";
import { readDatabaseUrl } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { saveMisses } from "../src/lib/misses";

nextEnv.loadEnvConfig(process.cwd(), true);

// Works out the misses of a finished run again, free of charge, replacing that run's misses only:
// for runs saved before misses were, or after the reasons change.
const runId = Number(process.argv[2]);
const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
if (!Number.isInteger(runId) || !ownerUrl.ok || !pipelineUrl.ok) {
  for (const env of [ownerUrl, pipelineUrl]) if (!env.ok) console.error(env.problem);
  if (!Number.isInteger(runId)) console.error("Usage: pnpm bench:misses <run id>");
  process.exit(1);
}

const owner = connectDatabase(ownerUrl.value);
const pipeline = connectDatabase<PipelineDatabase>(pipelineUrl.value);
try {
  const stored = await owner.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirstOrThrow();
  const firm = generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS });
  const saved = await saveMisses({ owner, pipeline }, runId, firm);
  console.log(`Saved ${saved} misses of run ${runId} with their reasons and evidence.`);
} finally {
  await Promise.all([owner.destroy(), pipeline.destroy()]);
}
