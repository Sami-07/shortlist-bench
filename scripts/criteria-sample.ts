import nextEnv from "@next/env";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import type { Kysely } from "kysely";
import { z } from "zod";
import { BRIEFS } from "../src/lib/briefs";
import { batchCheck } from "../src/lib/criteria-batch";
import { CHECK_SETTINGS, CheckSettings, liveChecker, type CriteriaChecker, type PersonCheck } from "../src/lib/criteria-check";
import { criteriaTruth, factAgreement, truthFacts, type FactAgreement } from "../src/lib/criteria-truth";
import { connectDatabase, type Database, type PipelineDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { fullFunnel, passesMustHaves } from "../src/lib/full-funnel";
import { Criterion, queryParser } from "../src/lib/funnel-criteria";
import { CheckOutcome, CriterionResult, type CheckedPerson } from "../src/lib/search-detail";
import { usd, type ProviderCall } from "../src/lib/spend";
import { isVoyageTier, voyageClient } from "../src/lib/voyage";
import { readRecords } from "../src/lib/visible-record";

// Measures the criteria check on dev briefs, apart from any benchmark run: how often it agrees with
// the hidden facts per criterion field, its tokens with their cache reads and writes, its cost, and
// for live checks its latency. A sample either runs the full funnel on briefs, or checks again
// people an earlier sample checked, with other settings. Each sample is saved in .checks/ after
// every brief, so a stop keeps what was paid for.

const USAGE =
  "Usage: pnpm tsx scripts/criteria-sample.ts --job NAME --budget D\n" +
  "         (--briefs D3,D7 --voyage-budget D --parse-budget D [--depth 50] [--voyage-tier free|1] | --from NAME [--people N | --only 12,40])\n" +
  "         [--model haiku|sonnet] [--effort low|medium|high] [--thinking adaptive|between_tools] [--max-tokens N] [--batch]\n" +
  "  --job      names the sample, its ledger job and its files in .checks/\n" +
  "  --budget   the most the job's checks may spend on Anthropic\n" +
  "  --briefs   dev briefs to run the full funnel on, checking the top --depth people of each, live\n" +
  "  --from     an earlier sample whose first --people checked people of each brief, or those --only names, are checked again\n" +
  "  --batch    check through the Message Batches API at half price; only with --from";

const SampledPerson = z.object({
  personId: z.number(),
  rerankScore: z.number(),
  check: z.object({ personId: z.number(), outcome: CheckOutcome, problem: z.string().nullable(), results: z.array(CriterionResult) }),
  truth: z.array(z.boolean().nullable()),
});
const SampledBrief = z.object({
  briefId: z.string(),
  query: z.string(),
  criteria: z.array(Criterion),
  funnelLatencyMs: z.number().nullable(),
  checkLatencyMs: z.number().nullable(),
  // Samples saved before reading the records was timed apart have none.
  readLatencyMs: z.number().nullable().optional(),
  people: z.array(SampledPerson),
});
type SampledBrief = z.infer<typeof SampledBrief>;

const Name = z.string().regex(/^[a-z0-9-]+$/);
const Amount = z.coerce.number().positive().finite();
const Count = z.coerce.number().int().positive();
const Args = z.object({
  job: Name,
  budget: Amount,
  model: z.enum(["haiku", "sonnet"]),
  effort: z.string().optional(),
  thinking: z.string().optional(),
  "max-tokens": Count.optional(),
  batch: z.boolean(),
  briefs: z
    .string()
    .regex(/^\w+(,\w+)*$/)
    .transform((ids) => ids.split(","))
    .optional(),
  "voyage-budget": Amount.optional(),
  "parse-budget": Amount.optional(),
  "voyage-tier": z.string().refine(isVoyageTier),
  depth: Count,
  from: Name.optional(),
  people: Count.optional(),
  only: z
    .string()
    .regex(/^\d+(,\d+)*$/)
    .transform((ids) => ids.split(",").map(Number))
    .optional(),
});

nextEnv.loadEnvConfig(process.cwd(), true);
const args = readArgs();
const settings = CheckSettings.safeParse({
  ...CHECK_SETTINGS[args.model],
  ...(args.effort ? { effort: args.effort } : {}),
  ...(args.thinking ? { thinking: args.thinking } : {}),
  ...(args["max-tokens"] ? { maxTokens: args["max-tokens"] } : {}),
});
if (!settings.success) quit(settings.error.issues.map((issue) => issue.message).join("; "));

const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
const anthropicKey = readProviderEnv("anthropic", process.env);
const voyageKey = readProviderEnv("voyage", process.env);
if (!ownerUrl.ok || !pipelineUrl.ok || !anthropicKey.ok || (args.briefs && !voyageKey.ok)) {
  quit([ownerUrl, pipelineUrl, anthropicKey, voyageKey].flatMap((env) => (env.ok ? [] : [env.problem])).join("\n"));
}

const owner = connectDatabase(ownerUrl.value);
const pipeline = connectDatabase<PipelineDatabase>(pipelineUrl.value);
try {
  const stored = await owner.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirstOrThrow();
  const facts = truthFacts(generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS }));
  const truthOf = (briefId: string, criteria: Criterion[], personId: number) => {
    const brief = BRIEFS.find((known) => known.id === briefId);
    const person = facts.people.get(personId);
    if (!brief || !person) throw new Error(`Brief ${briefId} or person ${personId} is unknown`);
    return criteriaTruth(criteria, person, brief.rule, facts);
  };
  const job = { name: args.job, budgetUsd: args.budget, log: console.log, quiet: true };
  const live = liveChecker({ fetch, apiKey: anthropicKey.value, ledger: owner, job, settings: settings.data });
  const calls: ProviderCall[] = [];
  const sample: SampledBrief[] = [];

  if (args.briefs) {
    const voyage = voyageClient({
      fetch,
      apiKey: voyageKey.ok ? voyageKey.value : "",
      ledger: owner,
      job: { name: "criteria-voyage", budgetUsd: args["voyage-budget"] ?? 0, log: console.log, quiet: true },
      tier: args["voyage-tier"],
    });
    const parseJob = { name: "criteria-parse", budgetUsd: args["parse-budget"] ?? 0, log: console.log, quiet: true };
    const parse = queryParser({ fetch, apiKey: anthropicKey.value, ledger: owner, job: parseJob });
    // Only the check's calls are measured here, not the parser's or Voyage's.
    const checker: CriteriaChecker = {
      settings: settings.data,
      async check(query, criteria, records) {
        const run = await live.check(query, criteria, records);
        calls.push(...run.calls);
        return run;
      },
    };
    for (const id of args.briefs) {
      const brief = BRIEFS.find((known) => known.id === id);
      if (!brief) throw new Error(`Brief ${id} is unknown`);
      await waitForBenchmarks(owner);
      const deps = { voyage, parse, checker, clock: () => performance.now() };
      const found = await fullFunnel(pipeline, { query: brief.sentence, limit: 100, people: null }, deps, undefined, args.depth);
      const timing = found.detail.timing;
      if (!timing) throw new Error("The full funnel returned no timing");
      sample.push({
        briefId: brief.id,
        query: brief.sentence,
        criteria: found.detail.criteria,
        funnelLatencyMs: found.latencyMs,
        checkLatencyMs: timing.checkMs,
        readLatencyMs: timing.readMs,
        people: found.detail.checked.map((person) => ({
          personId: person.personId,
          rerankScore: person.rerankScore,
          check: { personId: person.personId, outcome: person.outcome, problem: person.problem, results: person.results },
          truth: truthOf(brief.id, found.detail.criteria, person.personId),
        })),
      });
      await save(args.job, sample);
      console.log(
        `${brief.id}: checked ${found.detail.checked.length} people; search ${found.latencyMs.toFixed(0)} ms: ` +
          `retrieval ${timing.retrievalMs.toFixed(0)}, reading records ${timing.readMs.toFixed(0)}, check ${timing.checkMs.toFixed(0)}.`,
      );
    }
  } else {
    const from = z.array(SampledBrief).parse(JSON.parse(await readFile(samplePath(args.from ?? ""), "utf8")));
    const only = args.only;
    const chosen = from
      .map((brief) => ({ ...brief, people: only ? brief.people.filter((person) => only.includes(person.personId)) : brief.people.slice(0, args.people) }))
      .filter((brief) => brief.people.length > 0);
    const records = await readRecords(pipeline, chosen.flatMap((brief) => brief.people.map((person) => person.personId)));
    const recordOf = (personId: number) => {
      const record = records.get(personId);
      if (!record) throw new Error(`Person ${personId} has no visible record`);
      return record;
    };
    const withChecks = (brief: SampledBrief, checks: Map<string, PersonCheck>): SampledBrief => ({
      ...brief,
      funnelLatencyMs: null,
      checkLatencyMs: null,
      readLatencyMs: null,
      people: brief.people.map((person) => {
        const check = checks.get(`${brief.briefId}-${person.personId}`);
        if (!check) throw new Error(`No check of person ${person.personId} for ${brief.briefId}`);
        return { ...person, check };
      }),
    });

    if (args.batch) {
      const items = chosen.flatMap((brief) =>
        brief.people.map((person) => ({ customId: `${brief.briefId}-${person.personId}`, query: brief.query, criteria: brief.criteria, record: recordOf(person.personId) })),
      );
      const statePath = `.checks/${args.job}.batch.json`;
      const done = await batchCheck({ fetch, apiKey: anthropicKey.value, ledger: owner, job, settings: settings.data, statePath }, items);
      calls.push(...done.calls);
      sample.push(...chosen.map((brief) => withChecks(brief, done.checks)));
      await save(args.job, sample);
    } else {
      for (const brief of chosen) {
        await waitForBenchmarks(owner);
        const run = await live.check(brief.query, brief.criteria, brief.people.map((person) => recordOf(person.personId)));
        calls.push(...run.calls);
        sample.push(withChecks(brief, new Map(run.checks.map((check) => [`${brief.briefId}-${check.personId}`, check]))));
        await save(args.job, sample);
      }
    }
    // The earlier sample's verdicts on the same people, for comparison.
    report("The earlier sample, on the same people", chosen, []);
  }

  report(`This sample (${settings.data.model}, effort ${settings.data.effort}, thinking ${settings.data.thinking})`, sample, calls);
} finally {
  await Promise.all([owner.destroy(), pipeline.destroy()]);
}

// Reads the command line, quitting with the usage on anything it cannot use: a sample either runs
// the full funnel on dev briefs, or checks again people of an earlier sample.
function readArgs() {
  const { values } = parseArgs({
    options: {
      job: { type: "string" },
      budget: { type: "string" },
      briefs: { type: "string" },
      "voyage-budget": { type: "string" },
      "parse-budget": { type: "string" },
      "voyage-tier": { type: "string", default: "free" },
      depth: { type: "string", default: "50" },
      from: { type: "string" },
      people: { type: "string" },
      only: { type: "string" },
      model: { type: "string", default: "haiku" },
      effort: { type: "string" },
      thinking: { type: "string" },
      "max-tokens": { type: "string" },
      batch: { type: "boolean", default: false },
    },
  });
  const parsed = Args.safeParse(values);
  if (!parsed.success) quit(`${parsed.error.issues.map((issue) => `--${issue.path.join(".")}: ${issue.message}`).join("\n")}\n${USAGE}`);
  const args = parsed.data;
  // Only dev briefs: the test briefs are for scoring a finished pipeline, never for tuning it.
  const devOnly = (args.briefs ?? []).every((id) => BRIEFS.find((brief) => brief.id === id)?.set === "dev");
  const fits = args.briefs
    ? args.from === undefined && args["voyage-budget"] !== undefined && args["parse-budget"] !== undefined && !args.batch && args.people === undefined && args.only === undefined
    : args.from !== undefined && (args.people === undefined || args.only === undefined);
  if (!devOnly || !fits) quit(USAGE);
  return args;
}

function quit(problem: string): never {
  console.error(problem);
  process.exit(1);
}

function samplePath(name: string) {
  return `.checks/${name}.sample.json`;
}

async function save(name: string, sample: SampledBrief[]) {
  await mkdir(".checks", { recursive: true });
  await writeFile(samplePath(name), JSON.stringify(sample, null, 1));
}

// Prints how often the check agreed with the hidden facts, per criterion field and on the decision
// that orders a search (does the person pass every must-have?), how many checks failed or were
// refused, unproven passes, tokens, cost and latency.
function report(title: string, sample: SampledBrief[], calls: ProviderCall[]) {
  const tallies = new Map<string, FactAgreement>();
  const decisions = { truePass: 0, falsePass: 0, falseFail: 0, trueFail: 0, unknown: 0 };
  for (const brief of sample) {
    const checked = brief.people.map((person, i): CheckedPerson => ({ ...person.check, rank: i + 1, rerankScore: person.rerankScore, passesMustHaves: false }));
    const truth = brief.people.map((person) => ({ personId: person.personId, truth: person.truth }));
    for (const field of factAgreement({ criteria: brief.criteria, lanes: { structured: [], notes: [] }, checked }, truth)) {
      const tally = tallies.get(field.field) ?? { field: field.field, scored: 0, agree: 0, falsePass: 0, falseFail: 0, unscored: 0 };
      tallies.set(field.field, {
        field: field.field,
        scored: tally.scored + field.scored,
        agree: tally.agree + field.agree,
        falsePass: tally.falsePass + field.falsePass,
        falseFail: tally.falseFail + field.falseFail,
        unscored: tally.unscored + field.unscored,
      });
    }
    for (const person of brief.people.filter((person) => person.check.outcome === "checked")) {
      const truths = person.truth.filter((_, i) => brief.criteria[i]?.mustHave);
      const isTrue = truths.includes(false) ? false : truths.includes(null) ? null : true;
      const passes = passesMustHaves(brief.criteria, person.check);
      if (isTrue === null) decisions.unknown++;
      else if (passes) decisions[isTrue ? "truePass" : "falsePass"]++;
      else decisions[isTrue ? "falseFail" : "trueFail"]++;
    }
  }

  const people = sample.flatMap((brief) => brief.people);
  const outcomes = people.reduce<Record<string, number>>((counts, person) => ({ ...counts, [person.check.outcome]: (counts[person.check.outcome] ?? 0) + 1 }), {});
  const unproven = people.flatMap((person) => person.check.results).filter((result) => result.unproven).length;
  const known = decisions.truePass + decisions.falsePass + decisions.falseFail + decisions.trueFail;
  console.log(`\n${title}: ${people.length} people in ${sample.length} searches; outcomes ${JSON.stringify(outcomes)}; ${unproven} unproven passes.`);
  console.log(
    `Passes every must-have: agrees with the hidden facts for ${decisions.truePass + decisions.trueFail} of ${known} people; ` +
      `${decisions.falsePass} false passes, ${decisions.falseFail} false fails, ${decisions.unknown} unknown.`,
  );
  console.log("field          scored    agree  false pass  false fail  unscored");
  for (const t of tallies.values()) {
    console.log(`${t.field.padEnd(14)} ${String(t.scored).padStart(6)} ${String(t.agree).padStart(8)} ${String(t.falsePass).padStart(11)} ${String(t.falseFail).padStart(11)} ${String(t.unscored).padStart(9)}`);
  }

  if (calls.length === 0) return;
  const sum = (pick: (call: ProviderCall) => number) => calls.reduce((total, call) => total + pick(call), 0);
  const cacheRead = sum((call) => call.cacheReadTokens ?? 0);
  const cacheWrite = sum((call) => call.cacheWriteTokens ?? 0);
  console.log(
    `${calls.length} calls: ${sum((call) => call.inputTokens) - cacheRead - cacheWrite} uncached input, ${cacheRead} cache-read and ${cacheWrite} cache-written input, ` +
      `${sum((call) => call.outputTokens)} output tokens (most ${Math.max(...calls.map((call) => call.outputTokens))}); ` +
      `${usd(sum((call) => call.costUsd))} in all, ${usd(sum((call) => call.costUsd) / calls.length)} per person.`,
  );
  for (const brief of sample) {
    if (brief.funnelLatencyMs === null) continue;
    console.log(`${brief.briefId}: search ${brief.funnelLatencyMs.toFixed(0)} ms, reading records ${brief.readLatencyMs?.toFixed(0)} ms, check ${brief.checkLatencyMs?.toFixed(0)} ms`);
  }
}

// Live checks are timed, and a benchmark running at the same time would slow both.
async function waitForBenchmarks(db: Kysely<Database>) {
  for (;;) {
    const running = await db.selectFrom("bench.run").select("id").where("status", "=", "running").execute();
    if (running.length === 0) return;
    console.log(`Waiting for benchmark run ${running.map((run) => run.id).join(", ")} to finish.`);
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  }
}
