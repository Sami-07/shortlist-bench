import type { Kysely } from "kysely";
import { z } from "zod";
import type { Brief } from "./briefs";
import { CHECK_SETTINGS } from "./criteria-check";
import type { Database } from "./db";
import { REVIEWS, type Review } from "./full-funnel";
import { PARSE_MODEL } from "./funnel-criteria";
import { StoredJudge } from "./judge-score";
import { isFullFunnel, isPipelineName, type PipelineName } from "./pipelines";
import { anthropicCostUsd, type AnthropicUsage } from "./prices";
import { mean, STORED_DEPTH } from "./results";
import { PROVIDER_CAP_USD, ProviderCall, spentUsd, usd } from "./spend";

// What a test run should cost, worked out before any of it is paid for, from the searches stored
// in finished runs: pnpm bench --plan. It prints totals only, so it shows nothing about a test brief.

// How many people adaptive review read a brief on the dev briefs, on average, when it could read 500
// (docs/tuning.md). At 1,000 a replay with a perfect check read 8 more a brief, so this runs a little low.
const ADAPTIVE_READ_ON_DEV = 189;
// pnpm bench:complete sends its checks in parts of this many people, so the most any one part can
// reserve stays small beside what is left under the cap.
export const PART = 50;

// A full funnel's paid calls: its retrieval's first, the parse and then the query's embedding (see
// funnel()), then one for each check.
export function splitCalls(usage: ProviderCall[]): { retrieval: ProviderCall[]; checks: ProviderCall[] } {
  const [parse, embedding, ...checks] = usage;
  if (parse?.model !== PARSE_MODEL || embedding?.provider !== "voyage") throw new Error("A full funnel's calls do not start with its parse and its query's embedding");
  return { retrieval: [parse, embedding], checks };
}

// The mean tokens of some calls, in the shape the price list reads.
export function meanUsage(calls: ProviderCall[]): AnthropicUsage {
  const of = (tokens: (call: ProviderCall) => number) => mean(calls.map(tokens));
  return {
    input_tokens: of((call) => call.inputTokens - (call.cacheReadTokens ?? 0) - (call.cacheWriteTokens ?? 0)),
    cache_read_input_tokens: of((call) => call.cacheReadTokens ?? 0),
    cache_creation_input_tokens: of((call) => call.cacheWriteTokens ?? 0),
    output_tokens: of((call) => call.outputTokens),
  };
}

// How many times a Haiku check's cost a Sonnet check costs, and where that comes from. Two stored
// sources: what each model really spent on the same calls of the stored judge check, both by batch,
// and what Sonnet's own full funnel checks cost by batch in completed runs; with both, the dearer,
// so the budget is not short. Failing both, Haiku's tokens at Sonnet's price, which is likely low,
// as Sonnet thinks at more length.
export async function sonnetPerHaiku(owner: Kysely<Database>, haikuUsage: AnthropicUsage): Promise<{ ratio: number; source: string }> {
  const haikuBatchUsd = anthropicCostUsd(CHECK_SETTINGS.haiku.model, haikuUsage, "batch");
  const sources: { ratio: number; source: string }[] = [];
  const judges = (await owner.selectFrom("bench.judge_check").select("result").execute()).map((row) => StoredJudge.parse(row.result));
  const haiku = judges.find((judge) => judge.model === CHECK_SETTINGS.haiku.model && judge.latencyMs === null);
  const sonnet = judges.find((judge) => judge.model === CHECK_SETTINGS.sonnet.model && judge.latencyMs === null);
  if (haiku && sonnet && haiku.calls === sonnet.calls && haiku.costUsd > 0) {
    const ratio = sonnet.costUsd / haiku.costUsd;
    sources.push({ ratio, source: `${ratio.toFixed(1)} times Haiku's, as in the stored judge check, where both checked the same ${sonnet.calls} calls by batch` });
  }
  const sonnetRows = await owner
    .selectFrom("bench.result")
    .innerJoin("bench.run", "bench.run.id", "bench.result.run_id")
    .select(["bench.result.usage", "bench.run.settings"])
    .where("bench.result.pipeline", "=", "full_funnel_sonnet")
    .where("bench.run.status", "=", "finished")
    .execute();
  const sonnetChecks = sonnetRows
    .filter((row) => z.object({ batchPipelines: z.array(z.string()).default([]) }).parse(row.settings).batchPipelines.includes("full_funnel_sonnet"))
    .flatMap((row) => splitCalls(z.array(ProviderCall).parse(row.usage)).checks);
  if (sonnetChecks.length > 0 && haikuBatchUsd > 0) {
    const perCheck = mean(sonnetChecks.map((call) => call.costUsd));
    sources.push({ ratio: perCheck / haikuBatchUsd, source: `${usd(perCheck)} a check, as Sonnet's ${sonnetChecks.length} full funnel checks by batch in stored runs cost` });
  }
  const dearest = sources.toSorted((a, b) => b.ratio - a.ratio)[0];
  if (dearest) return sources.length > 1 ? { ...dearest, source: `the dearer of two stored sources, ${dearest.source}` } : dearest;
  const ratio = anthropicCostUsd(CHECK_SETTINGS.sonnet.model, haikuUsage, "batch") / haikuBatchUsd;
  return { ratio, source: "at Haiku's tokens at Sonnet's price, likely low, as nothing Sonnet spent by batch is stored" };
}

type Spread = { expected: number; most: number };
const spread = (costs: number[]): Spread => ({ expected: mean(costs), most: Math.max(...costs) });
const times = (count: number, { expected, most }: Spread): Spread => ({ expected: count * expected, most: count * most });
const sum = (parts: Spread[]): Spread => ({ expected: parts.reduce((total, part) => total + part.expected, 0), most: parts.reduce((total, part) => total + part.most, 0) });

// The run pnpm bench would make, and the depth pnpm bench:complete would read Haiku's review to.
// withoutSonnet plans pnpm bench:complete --without-sonnet, which leaves Sonnet's batch checks out.
export type RunToPlan = { briefs: Brief[]; pipelines: PipelineName[]; review: Review; depth: number; withoutSonnet: boolean };

export async function planBenchmark(owner: Kysely<Database>, run: RunToPlan): Promise<string[]> {
  const stored = await owner
    .selectFrom("bench.result")
    .innerJoin("bench.run", "bench.run.id", "bench.result.run_id")
    .select(["bench.result.pipeline", "bench.result.usage", "bench.run.settings"])
    .where("bench.run.status", "=", "finished")
    .execute();
  // Each stored live search's paid calls before any check, by the retrieval it ran (the full
  // funnels retrieve as the funnel does), and every live Haiku and DeepSeek check.
  const fullFunnel = (pipeline: string) => isPipelineName(pipeline) && isFullFunnel(pipeline);
  const retrievalOf = (pipeline: string) => (fullFunnel(pipeline) ? "funnel" : pipeline);
  const retrievals = new Map<string, { anthropic: number; voyage: number }[]>();
  const haikuChecks: ProviderCall[] = [];
  const deepseekChecks: ProviderCall[] = [];
  for (const row of stored) {
    const batched = z.object({ batchPipelines: z.array(z.string()).default([]) }).parse(row.settings).batchPipelines;
    // Calls saved before each one recorded its excluded time come from older pipelines, whose cost is not today's.
    const parsed = z.array(ProviderCall).safeParse(row.usage);
    if (batched.includes(row.pipeline) || !parsed.success) continue;
    const usage = parsed.data;
    const { retrieval, checks } = fullFunnel(row.pipeline) ? splitCalls(usage) : { retrieval: usage, checks: [] };
    const cost = (provider: string) => retrieval.filter((call) => call.provider === provider).reduce((total, call) => total + call.costUsd, 0);
    retrievals.set(retrievalOf(row.pipeline), [...(retrievals.get(retrievalOf(row.pipeline)) ?? []), { anthropic: cost("anthropic"), voyage: cost("voyage") }]);
    if (row.pipeline === "full_funnel_haiku") haikuChecks.push(...checks);
    if (row.pipeline === "full_funnel_deepseek") deepseekChecks.push(...checks);
  }

  // Every pipeline searches each brief, and once more untimed to warm up, which checks one person.
  const searches = run.briefs.length + 1;
  const retrieval: { anthropic: Spread[]; voyage: Spread[] } = { anthropic: [], voyage: [] };
  for (const pipeline of run.pipelines) {
    const history = retrievals.get(retrievalOf(pipeline));
    if (!history) throw new Error(`No finished run has stored a live ${pipeline} search to expect from: run one brief through it first`);
    retrieval.anthropic.push(times(searches, spread(history.map((search) => search.anthropic))));
    retrieval.voyage.push(times(searches, spread(history.map((search) => search.voyage))));
  }
  const claudeFunnels = run.pipelines.filter((pipeline) => pipeline === "full_funnel_haiku" || pipeline === "full_funnel_sonnet");
  if (claudeFunnels.length > 0 && haikuChecks.length === 0) {
    throw new Error("No finished run has stored a live Haiku check to expect from: run one brief through full_funnel_haiku first");
  }
  const haikuCheck = haikuChecks.length === 0 ? { expected: 0, most: 0 } : spread(haikuChecks.map((call) => call.costUsd));
  const sonnet = await sonnetPerHaiku(owner, meanUsage(haikuChecks));
  const sonnetCheck = times(sonnet.ratio, haikuCheck);
  const adaptive = run.review.pageSize < run.review.depth;
  const read = { expected: adaptive ? Math.min(ADAPTIVE_READ_ON_DEV, run.review.depth) : run.review.depth, most: run.review.depth };
  const readText = adaptive ? `${read.expected} people a brief expected, as adaptive review read on the dev briefs, ${read.most} at most` : `${read.most} people a brief`;
  // Every brief's review, and the warm-up's one person.
  const reviews = (check: Spread) => ({ expected: (read.expected * run.briefs.length + 1) * check.expected, most: (read.most * run.briefs.length + 1) * check.most });
  const checks = claudeFunnels.map((pipeline) => reviews(pipeline === "full_funnel_haiku" ? haikuCheck : sonnetCheck));
  const stepOne = sum([...retrieval.anthropic, ...checks]);

  // DeepSeek's checks are live on Hive, at full price: as dear as its own checks in stored runs, or
  // without them as the stored judge check's DeepSeek calls. That keeps only their total, so the
  // most a check costs, and the run's most, are unknown.
  let deepseek: { expected: number; most: number | null; source: string } | null = null;
  if (run.pipelines.includes("full_funnel_deepseek")) {
    if (deepseekChecks.length > 0) {
      const check = spread(deepseekChecks.map((call) => call.costUsd));
      deepseek = { ...reviews(check), source: `${usd(check.expected)} a check, the mean of ${deepseekChecks.length} DeepSeek checks in stored runs` };
    } else {
      const judges = (await owner.selectFrom("bench.judge_check").select("result").execute()).map((row) => StoredJudge.parse(row.result));
      const judge = judges.find((stored) => stored.judge === "deepseek");
      if (!judge || judge.calls === 0) {
        throw new Error("Neither a finished run nor the judge check has stored a DeepSeek check to expect from: run one brief through full_funnel_deepseek first");
      }
      const perCall = judge.costUsd / judge.calls;
      deepseek = {
        expected: reviews({ expected: perCall, most: perCall }).expected,
        most: null,
        source: `${usd(perCall)} a check, the mean of the stored judge check's ${judge.calls} DeepSeek calls, which keeps no single call's cost`,
      };
    }
  }
  const deepseekCap = PROVIDER_CAP_USD.deepseek ?? Infinity;
  const deepseekRoom = deepseekCap - (await spentUsd(owner, "deepseek"));

  // Batch checks cost half the live price. The sweep reads from where adaptive review stopped down
  // to the depth; at most it reads from the top.
  const secondStep = run.pipelines.includes("full_funnel_haiku") && !run.pipelines.includes("full_funnel_sonnet") && adaptive;
  const batch = (check: Spread) => times(0.5, check);
  const sweep = { expected: Math.max(0, run.depth - read.expected) * run.briefs.length * batch(haikuCheck).expected, most: run.depth * run.briefs.length * batch(haikuCheck).most };
  const sonnetBatch = run.withoutSonnet ? { expected: 0, most: 0 } : times(REVIEWS.fixed.depth * run.briefs.length, batch(sonnetCheck));
  const stepTwo = sum([sweep, sonnetBatch]);
  // A part reserves its most before it is sent, so step two needs room for one beside what it spends.
  const partMost = PART * Math.max(batch(haikuCheck).most, run.withoutSonnet ? 0 : batch(sonnetCheck).most);

  const cap = PROVIDER_CAP_USD.anthropic ?? Infinity;
  const room = cap - (await spentUsd(owner, "anthropic"));
  const fits = (stepOneCost: number) => (room - stepOneCost >= stepTwo.expected + partMost ? "fits" : "does not fit");
  const keys = await owner
    .selectFrom("hidden.answer_key")
    .select(({ fn }) => ["brief_id", fn.countAll<number>().as("people")])
    .where("brief_id", "in", run.briefs.map((brief) => brief.id))
    .groupBy("brief_id")
    .execute();
  const range = ({ expected, most }: { expected: number; most: number | null }) => `expected ${usd(expected)}, ${most === null ? "the most unknown" : `at most ${usd(most)}`}`;
  return [
    `A run of ${run.briefs.length} briefs through ${run.pipelines.join(", ")}, ${adaptive ? "reviewing adaptively" : `reviewing the first ${run.review.depth}`}, from ${stored.length} stored searches. At most: each search and check as dear as the dearest stored.`,
    "  Step one, live:",
    `    Voyage, for searches and query embeddings: ${range(sum(retrieval.voyage))}`,
    `    Parsing the briefs on Anthropic: ${range(sum(retrieval.anthropic))}`,
    ...(claudeFunnels.length > 0 ? [`    Checks, ${readText}: ${range(sum(checks))}`] : []),
    ...(deepseek ? [`    DeepSeek's checks on Hive, ${readText}, ${deepseek.source}: ${range(deepseek)}`] : []),
    ...(secondStep
      ? [
          "  Step two, pnpm bench:complete, by batch at half price:",
          `    Haiku, from where adaptive review stopped down to ${run.depth} a brief: ${range(sweep)}`,
          run.withoutSonnet
            ? "    Sonnet: left out by --without-sonnet; it is in none of the test plan's comparisons"
            : `    Sonnet, the first ${REVIEWS.fixed.depth} people of each brief, ${sonnet.source}: ${range(sonnetBatch)}`,
          `  Anthropic: ${usd(room)} left under its cap of ${usd(cap)}. Step one should spend ${range(stepOne)} of it.`,
          `  Step two needs ${usd(stepTwo.expected + partMost)}, its expected cost and room to reserve one part of ${PART} at its most: after step one's expected cost it ${fits(stepOne.expected)}; after its most it ${fits(stepOne.most)}.`,
        ]
      : [`  Anthropic: ${usd(room)} left under its cap of ${usd(cap)}. The run should spend ${range(stepOne)} of it, and has no second step.`]),
    ...(deepseek
      ? [
          `  DeepSeek: ${usd(deepseekRoom)} left under its cap of ${usd(deepseekCap)}. The run should spend ${deepseek.most === null ? `expected ${usd(deepseek.expected)}` : range(deepseek)} of it: ` +
            `its expected cost ${deepseekRoom >= deepseek.expected ? "fits" : "does not fit"}; ` +
            `its most ${deepseek.most === null ? "is unknown" : deepseekRoom >= deepseek.most ? "fits" : "does not fit"}.`,
        ]
      : []),
    `  Every brief's answer key holds ${STORED_DEPTH} people or fewer: ${keys.length === run.briefs.length && keys.every((key) => Number(key.people) <= STORED_DEPTH) ? "yes" : "no"}.`,
  ];
}
