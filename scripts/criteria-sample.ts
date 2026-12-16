import nextEnv from "@next/env";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import type { Kysely } from "kysely";
import { z } from "zod";
import { BRIEFS } from "../src/lib/briefs";
import { batchCheck } from "../src/lib/criteria-batch";
import { CHECK_SETTINGS, CheckSettings, liveChecker, type CriteriaChecker, type PersonCheck } from "../src/lib/criteria-check";
import { checkAccuracy, criteriaTruth, truthFacts, type CheckAccuracy } from "../src/lib/criteria-truth";
import { connectDatabase, type Database, type PipelineDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { fullFunnel } from "../src/lib/full-funnel";
import { Criterion, queryParser } from "../src/lib/funnel-criteria";
import { CheckOutcome, CriterionResult, type CheckedPerson } from "../src/lib/search-detail";
import { usd, type ProviderCall } from "../src/lib/spend";
import { isVoyageTier, voyageClient } from "../src/lib/voyage";
import { readRecords } from "../src/lib/visible-record";

// Measures the criteria check on dev briefs, apart from any benchmark run: its accuracy against
// the hidden facts per criterion field, its tokens with their cache reads and writes, its cost,
// and for live checks its latency. A sample either runs the full funnel on briefs, or checks again
// people an earlier sample checked, with other settings. Each sample is saved in .checks/.

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm tsx scripts/criteria-sample.ts --job NAME --budget D\n" +
  "         (--briefs D3,D7 --voyage-budget D --parse-budget D [--depth 50] [--voyage-tier free|1] | --from NAME [--people N | --only 12,40])\n" +
  "         [--model haiku|sonnet] [--effort low|medium|high] [--thinking adaptive|between_tools] [--max-tokens N] [--batch]\n" +
  "  --job      names the sample, its ledger job and its files in .checks/\n" +
  "  --budget   the most the job's checks may spend on Anthropic\n" +
  "  --briefs   dev briefs to run the full funnel on, checking the top --depth people of each, live\n" +
  "  --from     an earlier sample whose first --people checked people of each brief, or those --only names, are checked again\n" +
  "  --batch    check through the Message Batches API at half price; only with --from";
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
  people: z.array(SampledPerson),
});
type SampledBrief = z.infer<typeof SampledBrief>;
const samplePath = (name: string) => `.checks/${name}.sample.json`;

const model = values.model === "sonnet" ? "sonnet" : values.model === "haiku" ? "haiku" : null;
const settings = model
  ? CheckSettings.safeParse({
      ...CHECK_SETTINGS[model],
      ...(values.effort ? { effort: values.effort } : {}),
      ...(values.thinking ? { thinking: values.thinking } : {}),
      ...(values["max-tokens"] ? { maxTokens: Number(values["max-tokens"]) } : {}),
    })
  : null;
const budget = Number(values.budget);
const fresh = values.briefs !== undefined;
const briefs = values.briefs?.split(",").map((id) => BRIEFS.find((brief) => brief.id === id)) ?? [];
// Only dev briefs: the test briefs are for scoring a finished pipeline, never for tuning it.
const devOnly = briefs.every((brief) => brief?.set === "dev");
const tier = values["voyage-tier"];
if (
  !values.job ||
  !/^[a-z0-9-]+$/.test(values.job) ||
  !(budget > 0) ||
  !settings?.success ||
  fresh === (values.from !== undefined) ||
  !devOnly ||
  (fresh && (!(Number(values["voyage-budget"]) > 0) || !(Number(values["parse-budget"]) > 0) || values.batch)) ||
  !isVoyageTier(tier)
) {
  console.error(usage);
  process.exit(1);
}
const checkSettings = settings.data;
const jobName = values.job;

const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
const anthropicKey = readProviderEnv("anthropic", process.env);
const voyageKey = fresh ? readProviderEnv("voyage", process.env) : null;
if (!ownerUrl.ok || !pipelineUrl.ok || !anthropicKey.ok || voyageKey?.ok === false) {
  for (const env of [ownerUrl, pipelineUrl, anthropicKey, voyageKey]) if (env && !env.ok) console.error(env.problem);
  process.exit(1);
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
  const checkJob = { name: jobName, budgetUsd: budget, log: console.log, quiet: true };
  const calls: ProviderCall[] = [];
  const sample: SampledBrief[] = [];

  if (fresh) {
    const voyage = voyageClient({
      fetch,
      apiKey: voyageKey?.ok ? voyageKey.value : "",
      ledger: owner,
      job: { name: "criteria-voyage", budgetUsd: Number(values["voyage-budget"]), log: console.log, quiet: true },
      tier,
    });
    const parse = queryParser({ fetch, apiKey: anthropicKey.value, ledger: owner, job: { name: "criteria-parse", budgetUsd: Number(values["parse-budget"]), log: console.log, quiet: true } });
    const live = liveChecker({ fetch, apiKey: anthropicKey.value, ledger: owner, job: checkJob, settings: checkSettings });
    for (const brief of briefs) {
      if (!brief) throw new Error("A brief is unknown");
      await waitForBenchmarks(owner);
      let checkLatencyMs = 0;
      const checker: CriteriaChecker = {
        settings: checkSettings,
        async check(query, criteria, records) {
          const run = await live.check(query, criteria, records);
          checkLatencyMs = run.latencyMs;
          calls.push(...run.calls);
          return run;
        },
      };
      const found = await fullFunnel(
        pipeline,
        { query: brief.sentence, limit: 100, people: null },
        { voyage, parse, checker, clock: () => performance.now() },
        undefined,
        Number(values.depth),
      );
      sample.push({
        briefId: brief.id,
        query: brief.sentence,
        criteria: found.detail.criteria,
        funnelLatencyMs: found.latencyMs,
        checkLatencyMs,
        people: found.detail.checked.map((person) => ({
          personId: person.personId,
          rerankScore: person.rerankScore,
          check: { personId: person.personId, outcome: person.outcome, problem: person.problem, results: person.results },
          truth: truthOf(brief.id, found.detail.criteria, person.personId),
        })),
      });
      console.log(`${brief.id}: checked ${found.detail.checked.length} people; search ${found.latencyMs.toFixed(0)} ms, of which the check ${checkLatencyMs.toFixed(0)} ms.`);
    }
  } else {
    const from = z.array(SampledBrief).parse(JSON.parse(await readFile(samplePath(values.from ?? ""), "utf8")));
    const take = values.people === undefined ? Infinity : Number(values.people);
    const only = values.only?.split(",").map(Number) ?? null;
    const chosen = from
      .map((brief) => ({ ...brief, people: only ? brief.people.filter((person) => only.includes(person.personId)) : brief.people.slice(0, take) }))
      .filter((brief) => brief.people.length > 0);
    const records = await readRecords(pipeline, chosen.flatMap((brief) => brief.people.map((person) => person.personId)));
    const recordOf = (personId: number) => {
      const record = records.get(personId);
      if (!record) throw new Error(`Person ${personId} has no visible record`);
      return record;
    };
    const checks = new Map<string, PersonCheck>();
    if (values.batch) {
      const items = chosen.flatMap((brief) =>
        brief.people.map((person) => ({ customId: `${brief.briefId}-${person.personId}`, query: brief.query, criteria: brief.criteria, record: recordOf(person.personId) })),
      );
      const done = await batchCheck({ fetch, apiKey: anthropicKey.value, ledger: owner, job: checkJob, settings: checkSettings, statePath: `.checks/${jobName}.batch.json` }, items);
      for (const [id, check] of done.checks) checks.set(id, check);
      calls.push(...done.calls);
    } else {
      const live = liveChecker({ fetch, apiKey: anthropicKey.value, ledger: owner, job: checkJob, settings: checkSettings });
      for (const brief of chosen) {
        await waitForBenchmarks(owner);
        const run = await live.check(brief.query, brief.criteria, brief.people.map((person) => recordOf(person.personId)));
        for (const check of run.checks) checks.set(`${brief.briefId}-${check.personId}`, check);
        calls.push(...run.calls);
      }
    }
    for (const brief of chosen) {
      const people = brief.people.map((person) => {
        const check = checks.get(`${brief.briefId}-${person.personId}`);
        if (!check) throw new Error(`No check of person ${person.personId} for ${brief.briefId}`);
        return { ...person, check };
      });
      sample.push({ ...brief, funnelLatencyMs: null, checkLatencyMs: null, people });
    }
    // The earlier sample's verdicts on the same people, for comparison.
    report("The earlier sample, on the same people", chosen, []);
  }

  await mkdir(".checks", { recursive: true });
  await writeFile(samplePath(jobName), JSON.stringify(sample, null, 1));
  report(`This sample (${checkSettings.model}, effort ${checkSettings.effort}, thinking ${checkSettings.thinking})`, sample, calls);
} finally {
  await Promise.all([owner.destroy(), pipeline.destroy()]);
}

// Prints accuracy per criterion field, how many checks failed or were refused, unproven passes,
// tokens and cost.
function report(title: string, sample: SampledBrief[], calls: ProviderCall[]) {
  const tallies = new Map<string, CheckAccuracy>();
  for (const brief of sample) {
    const checked = brief.people.map(
      (person, i): CheckedPerson => ({ ...person.check, rank: i + 1, rerankScore: person.rerankScore, passesMustHaves: false }),
    );
    const truth = brief.people.map((person) => ({ personId: person.personId, truth: person.truth }));
    for (const field of checkAccuracy({ criteria: brief.criteria, lanes: { structured: [], notes: [] }, checked }, truth)) {
      const tally = tallies.get(field.field) ?? { field: field.field, scored: 0, correct: 0, falsePass: 0, falseFail: 0, unscored: 0 };
      tallies.set(field.field, {
        field: field.field,
        scored: tally.scored + field.scored,
        correct: tally.correct + field.correct,
        falsePass: tally.falsePass + field.falsePass,
        falseFail: tally.falseFail + field.falseFail,
        unscored: tally.unscored + field.unscored,
      });
    }
  }
  const people = sample.flatMap((brief) => brief.people);
  const outcomes = people.reduce<Record<string, number>>((counts, person) => ({ ...counts, [person.check.outcome]: (counts[person.check.outcome] ?? 0) + 1 }), {});
  const unproven = people.flatMap((person) => person.check.results).filter((result) => result.unproven).length;
  console.log(`\n${title}: ${people.length} people in ${sample.length} searches; outcomes ${JSON.stringify(outcomes)}; ${unproven} unproven passes.`);
  // The decision that orders a search: does the person pass every must-have criterion?
  const decisions = { truePass: 0, falsePass: 0, falseFail: 0, trueFail: 0, unknown: 0 };
  for (const brief of sample) {
    const mustHave = brief.criteria.map((criterion) => criterion.mustHave);
    for (const person of brief.people.filter((person) => person.check.outcome === "checked")) {
      const passes = person.check.results.every((result, i) => result.pass || !mustHave[i]);
      const truths = person.truth.filter((_, i) => mustHave[i]);
      const isTrue = truths.includes(false) ? false : truths.includes(null) ? null : true;
      if (isTrue === null) decisions.unknown++;
      else if (passes) decisions[isTrue ? "truePass" : "falsePass"]++;
      else decisions[isTrue ? "falseFail" : "trueFail"]++;
    }
  }
  console.log(`Passes every must-have: ${JSON.stringify(decisions)}`);
  console.log("field          scored  correct  false pass  false fail  unscored");
  for (const t of tallies.values()) {
    console.log(`${t.field.padEnd(14)} ${String(t.scored).padStart(6)} ${String(t.correct).padStart(8)} ${String(t.falsePass).padStart(11)} ${String(t.falseFail).padStart(11)} ${String(t.unscored).padStart(9)}`);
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
    if (brief.funnelLatencyMs !== null) console.log(`${brief.briefId}: search ${brief.funnelLatencyMs.toFixed(0)} ms, check ${brief.checkLatencyMs?.toFixed(0)} ms`);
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
