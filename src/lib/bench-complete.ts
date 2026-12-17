import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Insertable, Kysely } from "kysely";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { answerKey, dataHash, DEPTH, foundIn, precisionAt, readRun, recallAt, type RunSettings } from "./bench";
import { BRIEFS } from "./briefs";
import { batchCheck, maxBatchCostUsd, type BatchItem } from "./criteria-batch";
import { CHECK_SETTINGS, type PersonCheck } from "./criteria-check";
import { factAgreement, searchTruth, truthFacts } from "./criteria-truth";
import type { Database, PipelineDatabase } from "./db";
import type { HiddenFacts } from "./facts";
import { passesMustHaves, REVIEWS } from "./full-funnel";
import { PARSE_MODEL } from "./funnel-criteria";
import { anthropicCostUsd } from "./prices";
import { rPrecision, type Agreement, type ReviewScores } from "./results";
import { CriteriaTruth, SearchDetail, type CheckedPerson } from "./search-detail";
import { BudgetExceededError, jobSpentUsd, PROVIDER_CAP_USD, ProviderCall, spentUsd, usd, type Job } from "./spend";
import { readRecords } from "./visible-record";

// The benchmark's second step, on a finished run whose Haiku full funnel reviewed adaptively live.
// Through the batch API, at half price, and with no second parse, it checks:
// - on Haiku, the people adaptive review did not read, in the funnel's order, down to the same depth
//   on every brief, which also fills the first 50 where adaptive review stopped sooner;
// - on Sonnet, the first 50 people of every brief, with Haiku's records, criteria and prompt.
// From every verdict it saves the Haiku rows' recall by review depth with both reviews, Sonnet's rows
// as a fixed review of 50 would rank them, and the settings the pages read. Each brief's checks of
// each model are one batch, kept in a folder on disk, so the job can stop at any moment and run
// again without paying twice.

// How deep the Haiku check reads every brief: 300 (where fixed review matched adaptive review on
// the dev briefs, docs/tuning.md), or 500, adaptive review's own limit.
export const SWEEP_DEPTHS = [300, 500] as const;
// The fixed reviews the review-depth chart shows, as deep as the sweep goes.
const POINTS = [10, 20, 30, 50, 100, 150, 200, 250, 300, 400, 500];
// The fixed review, which Sonnet's checks and the model comparison use: the first 50 people.
const FIRST = REVIEWS.fixed.depth;
const HAIKU = "full_funnel_haiku";
const SONNET = "full_funnel_sonnet";
const MODELS = ["haiku", "sonnet"] as const;
type Model = (typeof MODELS)[number];

// The final ranking of a review that read the first `reviewed` people of the funnel's order: those
// of them who passed come first, then everyone else, each in the funnel's order, as fullFunnel
// ranks. Nobody past the review passes.
export function reviewRanking(order: number[], passes: Set<number>, reviewed: number): number[] {
  const passed = new Set(order.slice(0, reviewed).filter((id) => passes.has(id)));
  return [...order.filter((id) => passed.has(id)), ...order.filter((id) => !passed.has(id))];
}

// A review's scores, from its ranking, as the run scores a search.
export function reviewScores(ranking: number[], answerKey: number[], reviewed: number): ReviewScores {
  return {
    reviewed,
    recallAt100: recallAt(DEPTH, ranking, answerKey),
    precisionAt10: precisionAt(10, ranking, answerKey),
    precisionAt30: precisionAt(30, ranking, answerKey),
    rPrecision: rPrecision(ranking.slice(0, DEPTH), answerKey),
  };
}

// A full funnel's paid calls: its retrieval's first, the parse and then the query's embedding (see
// funnel()), then one for each check.
function splitCalls(usage: ProviderCall[]): { retrieval: ProviderCall[]; checks: ProviderCall[] } {
  const [parse, embedding, ...checks] = usage;
  if (parse?.model !== PARSE_MODEL || embedding?.provider !== "voyage") throw new Error("A full funnel's calls do not start with its parse and its query's embedding");
  return { retrieval: [parse, embedding], checks };
}

type Connections = { owner: Kysely<Database>; pipeline: Kysely<PipelineDatabase> };
// depth is one of SWEEP_DEPTHS; folder keeps the batches' state and raw replies; job is the ledger
// job every batch is reserved and settled in, with its budget.
export type CompletionOptions = { depth: number; commit: string; folder: string; job: Job };

// One batch to send: one brief's checks on one model.
type Batch = { model: Model; briefId: string; items: BatchItem[]; statePath: string; resultsPath: string; mostUsd: number; expectedUsd: number | null; sent: boolean };

type BriefWork = {
  briefId: string;
  answerKey: number[];
  // The live Haiku search: its saved ranking, detail and calls.
  ranking: number[];
  detail: SearchDetail;
  usage: ProviderCall[];
  order: number[];
};

export type CompletionPlan = {
  runId: number;
  settings: RunSettings;
  depth: number;
  briefs: BriefWork[];
  batches: Batch[];
  liveChecks: number;
  // What is left to reserve in: the job's budget and Anthropic's cap, less what each has spent.
  roomUsd: number;
  // What the batches not sent yet need: their expected cost, and room for the dearest of them at its most.
  neededUsd: number;
  problem: string | null;
};

// Works out every check the completion makes and what it may cost, from the run's saved searches and
// the people's records as they are now, which must be the ones the run read. Free: it calls no model.
export async function planCompletion({ owner, pipeline }: Connections, runId: number, options: CompletionOptions): Promise<CompletionPlan> {
  const run = await readRun(owner, runId);
  if (!run) throw new Error(`Run ${runId} does not exist`);
  const { settings } = run;
  if (run.status !== "finished") throw new Error(`Run ${runId} is ${run.status}: carry it on with pnpm bench --resume ${runId} first`);
  if (settings.reviewSweep) throw new Error(`Run ${runId} is complete already: publish it with pnpm bench:publish ${runId}`);
  if (options.commit.endsWith("-dirty")) throw new Error("The working tree has uncommitted changes: commit them, or set them aside, so the checks use the run's own prompt");
  if (settings.commit !== options.commit) throw new Error(`Run ${runId} ran the code at ${settings.commit}, not ${options.commit}: check that commit out, so the checks use the run's own prompt`);
  if (!settings.pipelines.includes(HAIKU) || settings.pipelines.includes(SONNET)) {
    throw new Error(`Run ${runId} must have the Haiku full funnel and not the Sonnet one: this adds Sonnet, checking Haiku's people`);
  }
  const check = settings.criteriaCheck;
  if (check?.pageSize === undefined || check.pageSize >= check.depth) throw new Error(`Run ${runId} did not review adaptively: its live row must be adaptive review's`);
  if (!isDeepStrictEqual(check.pipelines[HAIKU], CHECK_SETTINGS.haiku)) throw new Error(`Run ${runId} checked on Haiku with other settings than this code's`);
  if (!SWEEP_DEPTHS.some((depth) => depth === options.depth) || options.depth > check.depth) throw new Error(`The depth must be one of ${SWEEP_DEPTHS.join(" or ")}, and no deeper than the run's review`);
  if (settings.data !== (await dataHash(owner))) throw new Error(`The chunks or embeddings have changed since run ${runId}, so the checks would read other records than it did`);

  const rows = (
    await owner.selectFrom("bench.result").select(["brief_id", "ranked_person_ids", "detail", "usage"]).where("run_id", "=", runId).where("pipeline", "=", HAIKU).execute()
  ).map((row) => ({ ...row, usage: z.array(ProviderCall).parse(row.usage) }));
  // Expected: each check at the mean tokens of this run's live Haiku checks, at each model's batch
  // price. Sonnet's replies were shorter than Haiku's where measured (CHECK_SETTINGS), so its figure
  // is likely high.
  const liveChecks = rows.flatMap((row) => splitCalls(row.usage).checks);
  const mean = (tokens: (call: ProviderCall) => number) => liveChecks.reduce((sum, call) => sum + tokens(call), 0) / liveChecks.length;
  const meanUsage =
    liveChecks.length === 0
      ? null
      : {
          input_tokens: mean((call) => call.inputTokens - (call.cacheReadTokens ?? 0) - (call.cacheWriteTokens ?? 0)),
          cache_read_input_tokens: mean((call) => call.cacheReadTokens ?? 0),
          cache_creation_input_tokens: mean((call) => call.cacheWriteTokens ?? 0),
          output_tokens: mean((call) => call.outputTokens),
        };

  const briefs: BriefWork[] = [];
  const batches: Batch[] = [];
  for (const brief of settings.briefs) {
    const row = rows.find((candidate) => candidate.brief_id === brief.id);
    if (!row) throw new Error(`Run ${runId} has no Haiku full funnel result for ${brief.id}`);
    const detail = SearchDetail.parse(row.detail);
    const order = detail.reachable;
    if (!order) throw new Error(`Run ${runId} was saved before a full funnel kept its whole order: run the live step again`);
    if (detail.checked.some((person, i) => person.personId !== order[i])) throw new Error(`Run ${runId}'s review of ${brief.id} did not read its order from the top`);
    const work = {
      briefId: brief.id,
      answerKey: await answerKey(owner, brief.id, settings.people),
      ranking: row.ranked_person_ids,
      detail,
      usage: row.usage,
      order,
    };
    briefs.push(work);

    const people = { haiku: order.slice(detail.checked.length, options.depth), sonnet: order.slice(0, FIRST) };
    const records = await readRecords(pipeline, [...new Set([...people.haiku, ...people.sonnet])]);
    for (const model of MODELS) {
      const items = people[model].map((personId) => {
        const record = records.get(personId);
        if (!record) throw new Error(`Person ${personId} has no visible record`);
        return { customId: `${brief.id}-${personId}`, query: brief.sentence, criteria: detail.criteria, record };
      });
      if (items.length === 0) continue;
      const statePath = join(options.folder, `${model}-${brief.id}.json`);
      batches.push({
        model,
        briefId: brief.id,
        items,
        statePath,
        resultsPath: join(options.folder, `${model}-${brief.id}.jsonl`),
        mostUsd: maxBatchCostUsd(CHECK_SETTINGS[model], items),
        expectedUsd: meanUsage && items.length * anthropicCostUsd(CHECK_SETTINGS[model].model, meanUsage, "batch"),
        sent: await exists(statePath),
      });
    }
  }

  // A batch reserves its most before it is sent, and batches go out while what is left covers them,
  // so the job finishes if the checks cost about what is expected. With no live checks to expect
  // from, every batch is needed at its most.
  const budget = options.job.budgetUsd;
  if (budget === undefined) throw new Error(`Job ${options.job.name} has no budget`);
  const cap = PROVIDER_CAP_USD.anthropic ?? Infinity;
  const roomUsd = Math.min(budget - (await jobSpentUsd(owner, options.job.name)), cap - (await spentUsd(owner, "anthropic")));
  const unsent = batches.filter((batch) => !batch.sent);
  const neededUsd = unsent.reduce((sum, batch) => sum + (batch.expectedUsd ?? batch.mostUsd), 0) + Math.max(0, ...unsent.map((batch) => batch.mostUsd));
  const problem =
    neededUsd > roomUsd
      ? `The batches not sent yet need ${usd(neededUsd)}, but ${usd(roomUsd)} is left under job ${options.job.name}'s budget of ${usd(budget)} and Anthropic's cap of ${usd(cap)}: raise --budget, or the cap if the account allows it`
      : null;
  return { runId, settings, depth: options.depth, briefs, batches, liveChecks: liveChecks.length, roomUsd, neededUsd, problem };
}

// The plan as the owner reads it before paying: totals only, so no test brief's size is shown.
export function planLines(plan: CompletionPlan): string[] {
  const total = (batches: Batch[]) => {
    const checks = batches.reduce((sum, batch) => sum + batch.items.length, 0);
    const expected = batches.every((batch) => batch.expectedUsd !== null) ? usd(batches.reduce((sum, batch) => sum + (batch.expectedUsd ?? 0), 0)) : "unknown";
    return `${checks} checks in ${batches.length} batches, expected ${expected}, at most ${usd(batches.reduce((sum, batch) => sum + batch.mostUsd, 0))}`;
  };
  const of = (model: Model) => plan.batches.filter((batch) => batch.model === model);
  const sent = plan.batches.filter((batch) => batch.sent).length;
  return [
    `Completing run ${plan.runId} by the batch API, at half price, on its ${plan.briefs.length} briefs:`,
    `  Haiku, the people adaptive review did not read, to ${plan.depth} a brief: ${total(of("haiku"))}`,
    `  Sonnet, the first ${FIRST} people of each brief: ${total(of("sonnet"))}`,
    `  In all: ${total(plan.batches)}`,
    `  Expected from the mean tokens of the run's ${plan.liveChecks} live Haiku checks; Sonnet's at Haiku's token counts, likely high. At most: every check using its whole token limit.`,
    `  ${sent} batches were sent before and are reserved already. The rest need ${usd(plan.neededUsd)}: their expected cost, and room to reserve the dearest at its most. ${usd(plan.roomUsd)} is left.`,
  ];
}

// Runs the completion: prints the plan, refuses it when what is left cannot cover it, sends the
// batches in turns, then saves everything the pages read in one transaction. A stop at any moment
// loses nothing: run it again and it picks up every batch sent, by its id, and pays for none twice.
export async function completeRun(
  db: Connections,
  runId: number,
  options: CompletionOptions & { fetch: typeof globalThis.fetch; apiKey: string; hidden: HiddenFacts; sleep?: (ms: number) => Promise<void> },
): Promise<void> {
  const { owner } = db;
  const { job, folder } = options;
  const plan = await planCompletion(db, runId, options);
  for (const line of planLines(plan)) job.log(line);
  if (plan.problem) throw new BudgetExceededError(plan.problem);

  await mkdir(folder, { recursive: true });
  const sweepPath = join(folder, "sweep.json");
  const SweepFile = z.object({ depth: z.number() });
  if (await exists(sweepPath)) {
    const { depth } = SweepFile.parse(JSON.parse(await readFile(sweepPath, "utf8")));
    if (depth !== plan.depth) throw new Error(`Run ${runId}'s Haiku batches were sent ${depth} deep; ${plan.depth} deep would pay again for people they checked: use --depth ${depth}`);
  } else await writeFile(sweepPath, JSON.stringify({ depth: plan.depth }));

  // Batches sent before go first: they are reserved already. Any other goes out only while what is
  // left covers its most, and takes that from it; one that ends gives back what it did not spend.
  // Otherwise it waits for one in flight to end. The spend ledger checks every reservation again.
  const done = new Map<Batch, { checks: Map<string, PersonCheck>; calls: ProviderCall[] }>();
  const failures: unknown[] = [];
  const waiting = plan.batches.toSorted((a, b) => Number(b.sent) - Number(a.sent));
  const inFlight = new Set<Promise<void>>();
  let roomUsd = plan.roomUsd;
  const send = (batch: Batch) => {
    if (!batch.sent) roomUsd -= batch.mostUsd;
    const deps = { fetch: options.fetch, apiKey: options.apiKey, ledger: owner, job, settings: CHECK_SETTINGS[batch.model], statePath: batch.statePath, resultsPath: batch.resultsPath, sleep: options.sleep };
    const flight: Promise<void> = batchCheck(deps, batch.items).then(
      (result) => {
        done.set(batch, result);
        if (!batch.sent) roomUsd += batch.mostUsd - result.calls.reduce((sum, call) => sum + call.costUsd, 0);
      },
      (error: unknown) => void failures.push(error),
    );
    inFlight.add(flight);
    // flight never rejects: its error is kept in failures. This only takes it off the list.
    void flight.finally(() => inFlight.delete(flight));
  };
  while (waiting.length > 0) {
    const next = waiting[0];
    if (next.sent || next.mostUsd <= roomUsd) {
      send(next);
      waiting.shift();
    } else if (inFlight.size > 0) {
      await Promise.race(inFlight);
    } else {
      failures.push(new BudgetExceededError(`A batch that reserves up to ${usd(next.mostUsd)} does not fit in the ${usd(roomUsd)} left`));
      break;
    }
  }
  await Promise.all(inFlight);
  if (failures.length > 0) {
    throw new AggregateError(failures, `${failures.length} batches did not finish. Those sent are kept in ${folder}: run the same command again to pick them up, paying for nothing twice`);
  }

  const facts = truthFacts(options.hidden);
  const checksOf = (model: Model, briefId: string) => {
    const batch = plan.batches.find((candidate) => candidate.model === model && candidate.briefId === briefId);
    const result = batch && done.get(batch);
    return { checks: new Map([...(result?.checks.values() ?? [])].map((check) => [check.personId, check])), calls: result?.calls ?? [] };
  };
  const agreementOf = (detail: SearchDetail, truth: CriteriaTruth): Agreement =>
    factAgreement(detail, truth).reduce(
      (total, field) => ({
        agree: total.agree + field.agree,
        scored: total.scored + field.scored,
        falsePass: total.falsePass + field.falsePass,
        falseFail: total.falseFail + field.falseFail,
      }),
      { agree: 0, scored: 0, falsePass: 0, falseFail: 0 },
    );
  const haikuAgreement: Record<string, Agreement> = {};
  const sonnetAgreement: Record<string, Agreement> = {};
  let sweepCostUsd = 0;
  const sweeps: { briefId: string; recallByDepth: string }[] = [];
  const sonnetRows: Insertable<Database["bench.result"]>[] = [];
  for (const work of plan.briefs) {
    const brief = plan.settings.briefs.find((saved) => saved.id === work.briefId);
    const rule = BRIEFS.find((known) => known.id === work.briefId && known.sentence === brief?.sentence)?.rule;
    if (!rule) throw new Error(`Brief ${work.briefId} has changed since run ${runId}, or this code does not have it`);
    const { order, answerKey: key } = work;
    const { criteria } = work.detail;
    const checked = (check: PersonCheck): CheckedPerson => ({ ...check, rank: 0, passesMustHaves: passesMustHaves(criteria, check) });

    // Haiku: adaptive review's verdicts, then the batch's on the people past where it stopped, in the
    // funnel's order. A refused, cut-off or unanswered check never passes.
    const haiku = checksOf("haiku", work.briefId);
    sweepCostUsd += haiku.calls.reduce((sum, call) => sum + call.costUsd, 0);
    const haikuChecked = [
      ...work.detail.checked,
      ...order.slice(work.detail.checked.length, plan.depth).map((personId) => {
        const check = haiku.checks.get(personId);
        if (!check) throw new Error(`No Haiku check of person ${personId} for ${work.briefId}`);
        return checked(check);
      }),
    ];
    const haikuPasses = new Set(haikuChecked.filter((person) => person.passesMustHaves).map((person) => person.personId));
    sweeps.push({
      briefId: work.briefId,
      recallByDepth: JSON.stringify({
        points: POINTS.filter((reviewed) => reviewed <= plan.depth).map((reviewed) => ({ reviewed, recall: recallAt(DEPTH, reviewRanking(order, haikuPasses, reviewed), key) })),
        fixed: reviewScores(reviewRanking(order, haikuPasses, FIRST), key, Math.min(FIRST, order.length)),
        adaptive: reviewScores(work.ranking, key, work.detail.checked.length),
      }),
    });
    const haikuFirst = { ...work.detail, checked: haikuChecked.slice(0, FIRST) };
    haikuAgreement[work.briefId] = agreementOf(haikuFirst, searchTruth(haikuFirst, rule, facts));

    // Sonnet: the first 50, ranked as a fixed review ranks them. Its search reuses Haiku's parse and
    // embedding, so it counts their cost too; its checks are at batch price, and it has no latency.
    const sonnet = checksOf("sonnet", work.briefId);
    const sonnetChecks = order.slice(0, FIRST).map((personId) => {
      const check = sonnet.checks.get(personId);
      if (!check) throw new Error(`No Sonnet check of person ${personId} for ${work.briefId}`);
      return checked(check);
    });
    const ranking = reviewRanking(order, new Set(sonnetChecks.filter((person) => person.passesMustHaves).map((person) => person.personId)), FIRST);
    const rankOf = new Map(ranking.map((personId, i) => [personId, i + 1]));
    const detail = SearchDetail.parse({ ...work.detail, checked: sonnetChecks.map((person) => ({ ...person, rank: rankOf.get(person.personId) ?? 0 })), timing: undefined });
    const truth = searchTruth(detail, rule, facts);
    sonnetAgreement[work.briefId] = agreementOf(detail, truth);
    const top = ranking.slice(0, DEPTH);
    const usage = [...splitCalls(work.usage).retrieval, ...sonnet.calls];
    sonnetRows.push({
      run_id: runId,
      brief_id: work.briefId,
      pipeline: SONNET,
      answer_key_size: key.length,
      found_in_top_100: foundIn(DEPTH, top, key),
      recall_at_100: recallAt(DEPTH, top, key),
      precision_at_10: precisionAt(10, top, key),
      precision_at_30: precisionAt(30, top, key),
      latency_ms: 0,
      cost_usd: usage.reduce((sum, call) => sum + call.costUsd, 0),
      usage: JSON.stringify(usage),
      ranked_person_ids: top,
      detail: JSON.stringify(detail),
      criteria_truth: JSON.stringify(CriteriaTruth.parse(truth)),
      r_precision: rPrecision(top, key),
    });
  }

  const check = plan.settings.criteriaCheck;
  if (!check) throw new Error(`Run ${runId} has no criteria check settings`);
  const completed: RunSettings = {
    ...plan.settings,
    pipelines: [...plan.settings.pipelines, SONNET],
    // Sonnet's model settings beside Haiku's; it read the first 50 of each brief, not the review above.
    criteriaCheck: { ...check, pipelines: { ...check.pipelines, [SONNET]: CHECK_SETTINGS.sonnet } },
    modelComparison: [HAIKU, SONNET],
    batchPipelines: [...(plan.settings.batchPipelines ?? []), SONNET],
    reviewSweep: { depth: plan.depth, api: "batch", costUsd: sweepCostUsd },
    modelAgreement: { [HAIKU]: haikuAgreement, [SONNET]: sonnetAgreement },
  };
  await owner.transaction().execute(async (trx) => {
    for (const sweep of sweeps) {
      await trx
        .updateTable("bench.result")
        .set({ recall_by_depth: sweep.recallByDepth })
        .where("run_id", "=", runId)
        .where("brief_id", "=", sweep.briefId)
        .where("pipeline", "=", HAIKU)
        .execute();
    }
    await trx.insertInto("bench.result").values(sonnetRows).execute();
    await trx.updateTable("bench.run").set({ settings: JSON.stringify(completed) }).where("id", "=", runId).execute();
  });
  const sonnetCostUsd = sonnetRows.reduce((sum, row) => sum + row.cost_usd, 0);
  job.log(`Saved run ${runId}'s completion: Haiku's batch checks cost ${usd(sweepCostUsd)}, Sonnet's searches ${usd(sonnetCostUsd)} with the parses and embeddings they reuse.`);
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
      throw error;
    },
  );
}
