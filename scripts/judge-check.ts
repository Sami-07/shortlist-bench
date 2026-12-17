import nextEnv from "@next/env";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { BRIEFS } from "../src/lib/briefs";
import { batchCheck } from "../src/lib/criteria-batch";
import { CHECK_SETTINGS, checkRequest, maxCheckCostUsd, type PersonCheck } from "../src/lib/criteria-check";
import { connectDatabase, type PipelineDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { JUDGE_HIVE_MAX_TOKENS, JUDGE_HIVE_THINKING, judgeHivePrompt, judgeWithHive } from "../src/lib/judge-hive";
import { drawJudgeCases, type JudgeCase } from "../src/lib/judge-pairs";
import {
  compareJudges,
  JUDGE_CHECK_CAVEATS,
  JUDGE_CHECK_MEANING,
  JudgedPair,
  replaceJudgeChecks,
  scoreJudge,
  StoredJudge,
  type Split,
} from "../src/lib/judge-score";
import { JUDGE_SEARCHES } from "../src/lib/judge-searches";
import { hiveRequest, NOTES_MODEL, openHive } from "../src/lib/notes-hive";
import { randomFor, shuffle } from "../src/lib/random";
import { usd } from "../src/lib/spend";
import { readRecords } from "../src/lib/visible-record";

// The judge check: Haiku, Sonnet and DeepSeek V4.1 Flash judge the same people against the same
// criteria, with the criteria check's prompt, and are scored against the hidden facts. Haiku and
// Sonnet go through the batch API with the pipelines' settings; DeepSeek goes through Hive, live,
// thinking at high effort. A batch and every answered Hive call are kept in .checks/judge/, so the
// same command run again does not pay for them again. --plan shows the pairs and the most each
// judge can cost, at no cost; --store compares the three full runs and saves them for the site.

const USAGE =
  "Usage: pnpm judge --plan\n" +
  "       pnpm judge --judge haiku|sonnet|deepseek --budget D [--trial N]\n" +
  "       pnpm judge --store\n" +
  "  --plan    prints the pairs, how true and false ones balance, and the most each judge can cost, at no cost\n" +
  "  --judge   runs one judge on every pair, or with --trial on N calls only, spending at most --budget dollars\n" +
  "  --store   scores the three full runs against each other and saves them to bench.judge_check";

// People drawn for each kind of near-miss in each search (see drawJudgeCases).
const PER_KIND = 2;
const FOLDER = ".checks/judge";
// Below Hive's limit of 5 a second, which other jobs on the same key share.
const HIVE_REQUESTS_PER_SECOND = 4;
const HIVE_CONCURRENCY = 16;
const JUDGES = ["haiku", "sonnet", "deepseek"] as const;

// A judge's run as saved on disk: what is stored for the site, less the comparisons, and its pairs.
const JudgeRun = StoredJudge.omit({ comparisons: true }).extend({ pairs: z.array(JudgedPair) });
type JudgeRun = z.infer<typeof JudgeRun>;

const { values: args } = parseArgs({
  options: { plan: { type: "boolean" }, store: { type: "boolean" }, judge: { type: "string" }, budget: { type: "string" }, trial: { type: "string" } },
});
const judge = JUDGES.find((known) => known === args.judge) ?? null;
const budget = Number(args.budget);
const trial = args.trial === undefined ? null : Number(args.trial);
if ([args.plan, args.store, args.judge !== undefined].filter(Boolean).length !== 1) quit("Give exactly one of --plan, --judge and --store.");
if (args.judge !== undefined && (judge === null || !(budget > 0))) quit("--judge needs haiku, sonnet or deepseek, and a --budget above 0.");
if (trial !== null && !(Number.isInteger(trial) && trial > 0)) quit("--trial needs a whole number of calls above 0.");

nextEnv.loadEnvConfig(process.cwd(), true);
const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
if (!ownerUrl.ok || !pipelineUrl.ok) quit([ownerUrl, pipelineUrl].flatMap((env) => (env.ok ? [] : [env.problem])).join("\n"));
const owner = connectDatabase(ownerUrl.value);
const pipeline = connectDatabase<PipelineDatabase>(pipelineUrl.value);

try {
  const stored = await owner.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirstOrThrow();
  const firm = generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS });
  const noteRows = await owner.selectFrom("visible.chunk").select(["person_id", "note_seq"]).where("kind", "=", "note").execute();
  const storedNotes = new Map<number, Set<number>>();
  for (const row of noteRows) {
    if (row.note_seq === null) continue;
    storedNotes.set(row.person_id, (storedNotes.get(row.person_id) ?? new Set<number>()).add(row.note_seq));
  }
  const cases = drawJudgeCases(JUDGE_SEARCHES, firm, storedNotes, PER_KIND);
  const searchOf = (judgeCase: JudgeCase) => {
    const search = JUDGE_SEARCHES.find((known) => known.id === judgeCase.searchId);
    if (!search) throw new Error(`Search ${judgeCase.searchId} is unknown`);
    return search;
  };
  const caseId = (judgeCase: JudgeCase) => `${judgeCase.searchId}-${judgeCase.personId}`;
  // Each criterion of a call, with its truth and where its evidence sits.
  const pairsOf = (judgeCase: JudgeCase) =>
    searchOf(judgeCase).criteria.map((criterion, i) => {
      const truth = judgeCase.truth[i];
      const evidence = judgeCase.evidence[i];
      if (truth === undefined || evidence === undefined) throw new Error(`${caseId(judgeCase)} has no truth or evidence for criterion ${i + 1}`);
      return { criterion, truth, evidence };
    });
  const recordsOf = async (chosen: JudgeCase[]) => {
    const records = await readRecords(pipeline, [...new Set(chosen.map((judgeCase) => judgeCase.personId))]);
    return (personId: number) => {
      const record = records.get(personId);
      if (!record) throw new Error(`Person ${personId} has no visible record`);
      return record;
    };
  };

  if (args.plan) {
    const pairs = cases.flatMap(pairsOf);
    console.log(`${cases.length} calls, ${pairs.length} pairs, ${pairs.filter((pair) => pair.truth).length} true and ${pairs.filter((pair) => !pair.truth).length} false.`);
    const tally = (key: (pair: (typeof pairs)[number]) => string) => {
      for (const [name, members] of Map.groupBy(pairs, key)) {
        console.log(`  ${name}: ${members.filter((pair) => pair.truth).length} true, ${members.filter((pair) => !pair.truth).length} false`);
      }
    };
    console.log("By field:");
    tally((pair) => pair.criterion.field);
    console.log("By where the evidence sits:");
    tally((pair) => pair.evidence);
    // The ledger reserves a batch's most for all its requests before it starts, and a Hive call's
    // most as that call starts, so a judge's budget must cover these.
    const recordOf = await recordsOf(cases);
    for (const name of ["haiku", "sonnet"] as const) {
      const settings = CHECK_SETTINGS[name];
      const most = cases.reduce((sum, judgeCase) => {
        const search = searchOf(judgeCase);
        return sum + maxCheckCostUsd(settings, checkRequest(settings, search.sentence, search.criteria, recordOf(judgeCase.personId)), "batch");
      }, 0);
      console.log(`${name}: its batch reserves ${usd(most)} before it starts`);
    }
    const deepseekMost = cases.reduce((sum, judgeCase) => {
      const search = searchOf(judgeCase);
      const prompt = judgeHivePrompt(search.sentence, search.criteria, recordOf(judgeCase.personId));
      return sum + hiveRequest(prompt, JUDGE_HIVE_MAX_TOKENS, undefined, JUDGE_HIVE_THINKING).maxCostUsd;
    }, 0);
    console.log(`deepseek: each call reserves its own most as it starts, ${usd(deepseekMost)} for all of them`);
  } else if (args.store) {
    // Each run is scored again from its pairs and given the current meaning and caveats, so a run
    // saved before either changed need not be run again.
    const SavedRun = JudgeRun.omit({ score: true, meaning: true, caveats: true });
    const runs = await Promise.all(
      JUDGES.map(async (name) => {
        const saved = SavedRun.parse(JSON.parse(await readFile(`${FOLDER}/judge-${name}.json`, "utf8")));
        return { ...saved, score: scoreJudge(saved.pairs), meaning: JUDGE_CHECK_MEANING, caveats: JUDGE_CHECK_CAVEATS };
      }),
    );
    const judges = runs.map((run) => ({
      ...run,
      comparisons: Object.fromEntries(runs.filter((other) => other.judge !== run.judge).map((other) => [other.judge, compareJudges(run.pairs, other.pairs)])),
    }));
    for (const stored of judges) {
      for (const [other, comparison] of Object.entries(stored.comparisons)) {
        if (stored.judge < other) {
          console.log(
            `${stored.judge} minus ${other}: ${(comparison.difference * 100).toFixed(1)} points of accuracy over ${comparison.pairs} pairs; ` +
              `of ${comparison.calls} calls, ${stored.judge} got more pairs right in ${comparison.firstBetter} and ${other} in ${comparison.secondBetter}; ` +
              `sign test p = ${comparison.pValue.toFixed(4)}`,
          );
        }
      }
    }
    await replaceJudgeChecks(owner, judges.map((stored) => StoredJudge.parse(stored)));
    console.log(`Stored ${judges.length} judges in bench.judge_check.`);
  } else if (judge !== null) {
    // A trial takes the first calls of a fixed shuffle, so it spans the searches. Each trial size is
    // its own ledger job and folder, so trials of different sizes share neither a batch nor costs.
    const shuffled = [...cases];
    shuffle(randomFor(firm.seed, "judge-trial"), shuffled);
    const chosen = trial === null ? cases : shuffled.slice(0, trial);
    const jobName = trial === null ? `judge-${judge}` : `judge-trial-${judge}-${trial}`;
    const job = { name: jobName, budgetUsd: budget, log: console.log, quiet: true };
    const recordOf = await recordsOf(chosen);
    const items = chosen.map((judgeCase) => ({
      id: caseId(judgeCase),
      query: searchOf(judgeCase).sentence,
      criteria: searchOf(judgeCase).criteria,
      record: recordOf(judgeCase.personId),
    }));
    await mkdir(`${FOLDER}/${jobName}`, { recursive: true });

    let checks: Map<string, PersonCheck>;
    let latencies: number[] = [];
    let tokens = { input: 0, cached: 0, output: 0, reasoning: 0 };
    let model: string;
    let settings: Record<string, unknown>;
    let thinking: string;
    if (judge !== "deepseek") {
      model = CHECK_SETTINGS[judge].model;
      settings = { ...CHECK_SETTINGS[judge], api: "batch" };
      thinking = `${CHECK_SETTINGS[judge].thinking} thinking at ${CHECK_SETTINGS[judge].effort} effort, as in the criteria check`;
      const apiKey = readProviderEnv("anthropic", process.env);
      if (!apiKey.ok) quit(apiKey.problem);
      const paths = { statePath: `${FOLDER}/${jobName}/batch.json`, resultsPath: `${FOLDER}/${jobName}/results.jsonl` };
      const batchItems = items.map((item) => ({ customId: item.id, query: item.query, criteria: item.criteria, record: item.record }));
      const done = await batchCheck({ fetch, apiKey: apiKey.value, ledger: owner, job, settings: CHECK_SETTINGS[judge], ...paths }, batchItems);
      checks = done.checks;
      for (const call of done.calls) {
        tokens.input += call.inputTokens;
        tokens.cached += call.cacheReadTokens ?? 0;
        tokens.output += call.outputTokens;
      }
    } else {
      model = NOTES_MODEL;
      settings = { maxTokens: JUDGE_HIVE_MAX_TOKENS, thinking: JUDGE_HIVE_THINKING, api: "live" };
      thinking = `thinking at ${JUDGE_HIVE_THINKING.effort} effort, up to ${JUDGE_HIVE_THINKING.maxTokens} thinking tokens`;
      const apiKey = readProviderEnv("deepseek", process.env);
      if (!apiKey.ok) quit(apiKey.problem);
      const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
      const hive = openHive({ db: owner, job, fetch, apiKey: apiKey.value, requestsPerSecond: HIVE_REQUESTS_PER_SECOND, sleep, now: Date.now, log: console.log });
      const done = await judgeWithHive(hive, `${FOLDER}/${jobName}`, items, HIVE_CONCURRENCY).catch((error: unknown) =>
        quit(`Stopped: ${error instanceof Error ? error.message : String(error)}\nEvery answered call is saved in ${FOLDER}/${jobName}/; run the same command again to go on.`),
      );
      checks = done.checks;
      latencies = done.latenciesMs;
      tokens = done.tokens;
    }

    // The verdict scored is the one the judge gave: a pass whose quote is not in the record is
    // still a pass, marked unproven.
    const pairs: JudgedPair[] = chosen.flatMap((judgeCase) => {
      const check = checks.get(caseId(judgeCase));
      if (!check) throw new Error(`No check of ${caseId(judgeCase)}`);
      return pairsOf(judgeCase).map(({ criterion, truth, evidence }, i) => {
        const result = check.outcome === "checked" ? check.results[i] : null;
        if (result === undefined) throw new Error(`The check of ${caseId(judgeCase)} has no result for criterion ${i + 1}`);
        return {
          searchId: judgeCase.searchId,
          personId: judgeCase.personId,
          criterion: i,
          field: criterion.field,
          evidence,
          truth,
          verdict: result === null ? null : result.pass || result.unproven,
          unproven: result === null ? false : result.unproven,
        };
      });
    });
    const outcomes = { checked: 0, refused: 0, cut_off: 0, failed: 0 };
    for (const check of checks.values()) outcomes[check.outcome]++;
    const spent = await owner.selectFrom("spend").select((eb) => eb.fn.sum<number>("cost_usd").as("total")).where("job", "=", jobName).executeTakeFirst();
    const costUsd = Number(spent?.total ?? 0);
    latencies.sort((a, b) => a - b);
    const percentile = (share: number) => {
      const ms = latencies[Math.min(latencies.length - 1, Math.ceil(share * latencies.length) - 1)];
      if (ms === undefined) throw new Error("There is no latency to take a percentile of");
      return ms;
    };
    const latencyMs = latencies.length === 0 ? null : { median: percentile(0.5), p90: percentile(0.9) };
    const score = scoreJudge(pairs);
    const run: JudgeRun = {
      judge,
      model,
      settings,
      thinking,
      calls: chosen.length,
      outcomes,
      costUsd,
      latencyMs,
      score,
      meaning: JUDGE_CHECK_MEANING,
      caveats: JUDGE_CHECK_CAVEATS,
      pairs,
    };
    await writeFile(`${FOLDER}/${jobName}.json`, JSON.stringify(run, null, 2));

    const share = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
    const percent = (split: Split) => {
      const { accuracy, falsePass, falseFail } = split;
      return (
        `accuracy ${share(accuracy.value)} (95% ${share(accuracy.low)} to ${share(accuracy.high)}), ` +
        `false pass ${share(falsePass.value)} of ${falsePass.of}, false fail ${share(falseFail.value)} of ${falseFail.of}, ` +
        `${split.noVerdict} of ${split.pairs} with no verdict, ${split.unprovenPasses} unproven passes`
      );
    };
    console.log(`\n${judge} (${model}, ${thinking}) on ${chosen.length} of ${cases.length} calls, ${pairs.length} pairs`);
    console.log(JUDGE_CHECK_MEANING);
    for (const caveat of JUDGE_CHECK_CAVEATS) console.log(caveat);
    console.log(`Outcomes: ${JSON.stringify(outcomes)}`);
    console.log(`All: ${percent(score)}`);
    for (const [name, split] of Object.entries(score.byEvidence)) console.log(`  evidence in ${name}: ${percent(split)}`);
    for (const [name, split] of Object.entries(score.byField)) console.log(`  ${name}: ${percent(split)}`);
    const letThrough = score.nearMissesLetThrough;
    console.log(
      `Near-misses let through: ${letThrough.count} of ${letThrough.of}, ${share(letThrough.value)} (95% ${share(letThrough.low)} to ${share(letThrough.high)})`,
    );
    const perCall = (count: number) => Math.round(count / chosen.length);
    console.log(`Tokens a call: ${perCall(tokens.input)} input (${perCall(tokens.cached)} cached), ${perCall(tokens.output)} output (${perCall(tokens.reasoning)} reasoning)`);
    console.log(`Cost: ${usd(costUsd)}, ${usd(costUsd / chosen.length)} a call; all ${cases.length} calls: about ${usd((costUsd / chosen.length) * cases.length)}`);
    if (latencyMs) {
      const mean = latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length;
      const seconds = cases.length / Math.min(HIVE_REQUESTS_PER_SECOND, HIVE_CONCURRENCY / (mean / 1000));
      console.log(`Latency: median ${(latencyMs.median / 1000).toFixed(1)} s, 90th percentile ${(latencyMs.p90 / 1000).toFixed(1)} s; all calls: about ${Math.ceil(seconds / 60)} minutes`);
    }
  }
} finally {
  await Promise.all([owner.destroy(), pipeline.destroy()]);
}

function quit(problem: string): never {
  console.error(`${problem}\n\n${USAGE}`);
  process.exit(1);
}
