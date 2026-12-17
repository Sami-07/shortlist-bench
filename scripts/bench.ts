import nextEnv from "@next/env";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { readRun, resumeBenchmark, runBenchmark } from "../src/lib/bench";
import { completionProblem, SWEEP_DEPTHS } from "../src/lib/bench-complete";
import { planBenchmark } from "../src/lib/bench-plan";
import { BRIEFS } from "../src/lib/briefs";
import { CHECK_SETTINGS, liveChecker } from "../src/lib/criteria-check";
import { connectDatabase, type PipelineDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { readStoredFirm } from "../src/lib/firm";
import { REVIEWS } from "../src/lib/full-funnel";
import { queryParser } from "../src/lib/funnel-criteria";
import { hiveChecker } from "../src/lib/judge-hive";
import { saveMissesAfterRun } from "../src/lib/misses";
import { openHive } from "../src/lib/notes-hive";
import { notesSample } from "../src/lib/notes-job";
import { isFullFunnel, isPipelineName, PIPELINE_NAMES } from "../src/lib/pipelines";
import { jobSpentUsd, usd } from "../src/lib/spend";
import { isVoyageTier, voyageClient } from "../src/lib/voyage";

nextEnv.loadEnvConfig(process.cwd(), true);

// Below Hive's limit of 5 requests a second, which other jobs on the same key share.
const HIVE_REQUESTS_PER_SECOND = 4;

const usage =
  "Usage: pnpm bench [--set dev|test] [--family N] [--brief ID] [--pipeline keyword,vector,...] [--sample] [--review fixed|adaptive] [--budget D] [--parse-budget D] [--check-budget D] [--deepseek-budget D] [--voyage-tier free|1]\n" +
  "       pnpm bench --plan [--set dev|test] [--family N] [--brief ID] [--pipeline keyword,vector,...] [--review fixed|adaptive] [--depth 300|500|1000] [--without-sonnet]\n" +
  "       pnpm bench --resume <run id> [--budget D] [--parse-budget D] [--check-budget D] [--deepseek-budget D] [--voyage-tier free|1]\n" +
  "  --brief        one brief by its id, such as D7, alone or with --set and --family that include it\n" +
  `  --pipeline     one or more of ${PIPELINE_NAMES.join(", ")} (default: all)\n` +
  "  --sample       search only the 200 people of the notes sample, and score against their part of each answer key\n" +
  "  --review       how the full funnels' criteria check reads each ranking: adaptive (pages of 10 until 40 people judged in a row fail, up to 1,000; the default) or fixed (the top 50, as live search checks)\n" +
  "  --resume       carry on a run that stopped part way, running only the searches it has no result for, with the same code\n" +
  "  --budget       the most the bench may spend in total, across all its runs; needed when a pipeline calls Voyage\n" +
  "  --parse-budget the most the funnels' query parsing may spend on Anthropic in total, across all runs; needed for a funnel\n" +
  "  --check-budget the most the Haiku and Sonnet full funnels' criteria checks may spend on Anthropic in total, across all runs; needed for either\n" +
  "  --deepseek-budget the most the DeepSeek full funnel's criteria checks may spend on Hive in total, across all runs; needed for full_funnel_deepseek\n" +
  "  --voyage-tier  the Voyage account's rate-limit tier: free (no payment method, the default) or 1\n" +
  "  --plan         prints what the run, and pnpm bench:complete after it, should cost, from the searches stored before, in totals only; it spends nothing\n" +
  "  --depth        with --plan, how deep pnpm bench:complete would read Haiku's review (default 300)\n" +
  "  --without-sonnet with --plan, plans pnpm bench:complete --without-sonnet, which leaves Sonnet's checks out";
const { values } = parseArgs({
  options: {
    set: { type: "string" },
    family: { type: "string" },
    brief: { type: "string" },
    pipeline: { type: "string" },
    sample: { type: "boolean", default: false },
    review: { type: "string" },
    resume: { type: "string" },
    budget: { type: "string" },
    "parse-budget": { type: "string" },
    "check-budget": { type: "string" },
    "deepseek-budget": { type: "string" },
    "voyage-tier": { type: "string", default: "free" },
    plan: { type: "boolean", default: false },
    depth: { type: "string", default: "300" },
    "without-sonnet": { type: "boolean", default: false },
  },
});
const requested = values.pipeline?.split(",") ?? [...PIPELINE_NAMES];
const pipelines = requested.filter(isPipelineName);
const family = values.family === undefined ? null : Number(values.family);
const resume = values.resume === undefined ? null : Number(values.resume);
const tier = values["voyage-tier"];
const budget = Number(values.budget ?? 0);
const briefs = BRIEFS.filter(
  (brief) =>
    (values.set === undefined || brief.set === values.set) &&
    (family === null || brief.family === family) &&
    (values.brief === undefined || brief.id === values.brief),
);
// Left out, the run takes the benchmark's default review; a resumed run keeps the review it started with.
const review = values.review === "fixed" || values.review === "adaptive" ? REVIEWS[values.review] : undefined;
if (values.brief !== undefined && !BRIEFS.some((brief) => brief.id === values.brief)) {
  console.error(`No brief has the id ${values.brief}`);
  process.exit(1);
}
const choosesSearches = values.set !== undefined || family !== null || values.brief !== undefined || values.pipeline !== undefined || values.sample || values.review !== undefined;
if (
  pipelines.length !== requested.length ||
  (values.set !== undefined && values.set !== "dev" && values.set !== "test") ||
  (family !== null && !BRIEFS.some((brief) => brief.family === family)) ||
  (resume !== null && (!Number.isInteger(resume) || resume < 1 || choosesSearches)) ||
  !isVoyageTier(tier) ||
  (values.review !== undefined && review === undefined) ||
  (values["without-sonnet"] && !values.plan) ||
  !(budget >= 0) ||
  briefs.length === 0
) {
  console.error(usage);
  process.exit(1);
}

const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
if (values.plan) {
  const depth = Number(values.depth);
  if (!ownerUrl.ok || !SWEEP_DEPTHS.some((known) => known === depth) || resume !== null || values.sample) {
    console.error(ownerUrl.ok ? usage : ownerUrl.problem);
    process.exit(1);
  }
  const owner = connectDatabase(ownerUrl.value);
  try {
    for (const line of await planBenchmark(owner, { briefs, pipelines, review: review ?? REVIEWS.adaptive, depth, withoutSonnet: values["without-sonnet"] })) console.log(line);
  } finally {
    await owner.destroy();
  }
  process.exit(0);
}
const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
if (!ownerUrl.ok || !pipelineUrl.ok) {
  for (const env of [ownerUrl, pipelineUrl]) if (!env.ok) console.error(env.problem);
  if (!pipelineUrl.ok) console.error("PIPELINE_DATABASE_URL is written by pnpm db:logins.");
  process.exit(1);
}

// The run records the code it ran, so any saved score can be traced back to it.
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const commit = `${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") ? "-dirty" : ""}`;

const owner = connectDatabase(ownerUrl.value);
const pipeline = connectDatabase<PipelineDatabase>(pipelineUrl.value);
try {
  // A resumed run searches with the pipelines it was started with.
  const searched = resume === null ? pipelines : ((await readRun(owner, resume))?.settings.pipelines ?? []);
  const paid = searched.some((name) => name !== "keyword");
  const parsing = searched.some((name) => name === "funnel" || (isPipelineName(name) && isFullFunnel(name)));
  const checking = searched.some((name) => name === "full_funnel_haiku" || name === "full_funnel_sonnet");
  const deepseekChecking = searched.includes("full_funnel_deepseek");
  const parseBudget = Number(values["parse-budget"] ?? 0);
  const checkBudget = Number(values["check-budget"] ?? 0);
  const deepseekBudget = Number(values["deepseek-budget"] ?? 0);
  if ((paid && !(budget > 0)) || (parsing && !(parseBudget > 0)) || (checking && !(checkBudget > 0)) || (deepseekChecking && !(deepseekBudget > 0))) {
    console.error(usage);
    process.exitCode = 1;
  } else {
    const voyageKey = paid ? readProviderEnv("voyage", process.env) : null;
    if (voyageKey?.ok === false) throw new Error(voyageKey.problem);
    const anthropicKey = parsing ? readProviderEnv("anthropic", process.env) : null;
    if (anthropicKey?.ok === false) throw new Error(anthropicKey.problem);
    const deepseekKey = deepseekChecking ? readProviderEnv("deepseek", process.env) : null;
    if (deepseekKey?.ok === false) throw new Error(deepseekKey.problem);
    // Each line the run prints carries its running total, so the ledger's line per call is left out.
    const job = { name: "bench", budgetUsd: budget, log: console.log, quiet: true };
    const voyage = voyageKey?.ok ? voyageClient({ fetch, apiKey: voyageKey.value, ledger: owner, job, tier }) : undefined;
    // Parsing has its own job, so its Anthropic spend has its own budget in the ledger.
    const parseJob = { name: "funnel-parse", budgetUsd: parseBudget, log: console.log, quiet: true };
    const parse = anthropicKey?.ok ? queryParser({ fetch, apiKey: anthropicKey.value, ledger: owner, job: parseJob }) : undefined;
    // The criteria checks have their own job too, and DeepSeek's its own on Hive; each search prints what they cost.
    const checkJob = { name: "criteria-check", budgetUsd: checkBudget, log: console.log, quiet: true };
    const deepseekJob = { name: "criteria-check-deepseek", budgetUsd: deepseekBudget, log: console.log, quiet: true };
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const checkers = {
      ...(anthropicKey?.ok && checking
        ? {
            full_funnel_haiku: liveChecker({ fetch, apiKey: anthropicKey.value, ledger: owner, job: checkJob, settings: CHECK_SETTINGS.haiku }),
            full_funnel_sonnet: liveChecker({ fetch, apiKey: anthropicKey.value, ledger: owner, job: checkJob, settings: CHECK_SETTINGS.sonnet }),
          }
        : {}),
      ...(deepseekKey?.ok
        ? {
            full_funnel_deepseek: hiveChecker(
              openHive({ db: owner, job: deepseekJob, fetch, apiKey: deepseekKey.value, requestsPerSecond: HIVE_REQUESTS_PER_SECOND, sleep, now: Date.now, log: console.log }),
              Date.now,
            ),
          }
        : {}),
    };
    // The sample is drawn from the firm's hidden facts, the criteria check is scored against them,
    // and the misses are worked out from them.
    const firm = await readStoredFirm(owner);
    const connections = { owner, pipeline, voyage, parse, checkers, hidden: firm };

    let runId: number;
    if (resume !== null) {
      await resumeBenchmark(connections, resume, commit, console.log);
      runId = resume;
    } else {
      let people: number[] | null = null;
      if (values.sample) {
        people = notesSample(firm, BRIEFS);
        console.log(`Searching only the ${people.length} people of the notes sample.`);
      }
      runId = await runBenchmark(connections, { briefs, pipelines, commit, people, review }, console.log);
    }
    const missesSaved = await saveMissesAfterRun({ owner, pipeline }, runId, firm, console.log);
    // A run that reviewed adaptively on Haiku alone has a second step, by batch, before its pages have everything.
    const saved = await readRun(owner, runId);
    const next =
      saved && completionProblem(saved.settings) === null
        ? `Complete it by batch, after seeing the cost with: pnpm bench:complete ${runId} --plan --budget D`
        : `Publish it, if it is a whole test run, with: pnpm bench:publish ${runId}`;
    console.log(
      `Saved run ${runId}. Voyage's ledger job, ${job.name}, has spent ${usd(await jobSpentUsd(owner, job.name))} in all, over every run; ` +
        `parsing is under ${parseJob.name}, the Claude checks under ${checkJob.name} and DeepSeek's under ${deepseekJob.name}. ${next}`,
    );
    if (!missesSaved) process.exitCode = 1;
  }
} finally {
  await Promise.all([owner.destroy(), pipeline.destroy()]);
}
