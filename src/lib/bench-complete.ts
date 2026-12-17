import { join } from "node:path";
import { sql, type Insertable, type Kysely } from "kysely";
import { z } from "zod";
import { answerKey, DEPTH, foundIn, holdingBenchLock, precisionAt, readRun, recallAt, type RunSettings } from "./bench";
import { meanUsage, PART, sonnetPerHaiku, splitCalls } from "./bench-plan";
import { BRIEFS, type Brief } from "./briefs";
import { batchCheck, maxBatchCostUsd, readBatchState, type BatchItem } from "./criteria-batch";
import { CHECK_SETTINGS, type PersonCheck } from "./criteria-check";
import { factAgreement, searchTruth, truthFacts } from "./criteria-truth";
import type { Database, PipelineDatabase } from "./db";
import type { HiddenFacts } from "./facts";
import { checkRequestsHash, passesMustHaves, REVIEWS, reviewRanking } from "./full-funnel";
import { anthropicCostUsd } from "./prices";
import { rPrecision, STORED_DEPTH, type Agreement, type ReviewScores } from "./results";
import { CriteriaTruth, SearchDetail, type CheckedPerson } from "./search-detail";
import { BudgetExceededError, jobSpentUsd, PROVIDER_CAP_USD, ProviderCall, spentUsd, usd, type Job } from "./spend";
import { readRecords } from "./visible-record";

// The benchmark's second step, pnpm bench:complete: on a run whose Haiku full funnel reviewed
// adaptively live, it checks by batch, at half price, Haiku's people past where that review stopped
// and, unless the owner leaves Sonnet out, Sonnet's first 50, then saves both reviews' scores,
// Sonnet's rows and what the pages read. A batch is sent once, whatever stops the job: run it again
// and it picks each one up by its id.

// How deep the Haiku check reads every brief: 300 (where fixed review matched adaptive review on
// the dev briefs, docs/tuning.md), 500, adaptive review's limit before, or 1,000, its own limit.
export const SWEEP_DEPTHS = [300, 500, 1000] as const;
// The fixed reviews the review-depth chart shows, as deep as the sweep goes.
const POINTS = [10, 20, 30, 50, 100, 150, 200, 250, 300, 400, 500, 750, 1000];
// The fixed review, which Sonnet's checks and the model comparison use: the first 50 people.
const FIRST = REVIEWS.fixed.depth;
const HAIKU = "full_funnel_haiku";
const SONNET = "full_funnel_sonnet";
const MODELS = ["haiku", "sonnet"] as const;
type Model = (typeof MODELS)[number];

// Why pnpm bench:complete would not take a run with these settings, or null when it would.
export function completionProblem(settings: RunSettings): string | null {
  if (!settings.pipelines.includes(HAIKU) || settings.pipelines.includes(SONNET)) {
    return "it must have the Haiku full funnel and not the Sonnet one: this adds Sonnet, checking Haiku's people";
  }
  const check = settings.criteriaCheck;
  if (check?.pageSize === undefined || check.pageSize >= check.depth) return "it did not review adaptively, so there is nothing past its review to check";
  return null;
}

// A review's scores, from its ranking, as the run scores a search. Only the ranking's first
// knownDepth places are known (see rPrecision); costUsd is what its search cost at live prices.
export function reviewScores(ranking: number[], answerKey: number[], reviewed: number, knownDepth: number, costUsd: number | null): ReviewScores {
  return {
    reviewed,
    recallAt100: recallAt(DEPTH, ranking, answerKey),
    precisionAt10: precisionAt(10, ranking, answerKey),
    precisionAt30: precisionAt(30, ranking, answerKey),
    rPrecision: rPrecision(ranking, answerKey, knownDepth),
    costUsd,
  };
}

type Connections = { owner: Kysely<Database>; pipeline: Kysely<PipelineDatabase> };
// depth is one of SWEEP_DEPTHS; folder keeps the batches' state and raw replies; job is the ledger
// job every batch of this run is reserved and settled in, with its budget; withoutSonnet leaves the
// Sonnet full funnel out of the run, which none of docs/test-plan.md's comparisons uses.
export type CompletionOptions = { depth: number; commit: string; folder: string; job: Job; withoutSonnet: boolean };

// One round of one part of a brief's checks on one model. A part is up to PART people at fixed
// places in the funnel's order, so a deeper sweep only adds parts; a round sends again the people
// the part's last round left unanswered. new: never sent; sent: waiting on it; settled: paid for.
type Batch = {
  model: Model;
  briefId: string;
  items: BatchItem[];
  statePath: string;
  resultsPath: string;
  mostUsd: number;
  expectedUsd: number | null;
  state: "new" | "sent" | "settled";
};

type BriefWork = {
  briefId: string;
  rule: Brief["rule"];
  answerKey: number[];
  // The live Haiku search: its detail and calls, and its whole order, everyone its review could reach.
  detail: SearchDetail;
  usage: ProviderCall[];
  order: number[];
};

export type CompletionPlan = {
  runId: number;
  settings: RunSettings;
  depth: number;
  withoutSonnet: boolean;
  briefs: BriefWork[];
  batches: Batch[];
  liveChecks: number;
  sonnetSource: string;
  // What is left to reserve in: the job's budget and Anthropic's cap, less what each has spent.
  roomUsd: number;
  // What the batches sent but not collected hold reserved, at their most, until they are collected.
  heldUsd: number;
  // What the batches not sent yet need: their expected cost, and room for the dearest of them at its most.
  neededUsd: number;
  problem: string | null;
};

// Works out every check the completion makes and what it may cost, from the run's saved searches and
// the people's records as they are now. Free: it calls no model.
export async function planCompletion({ owner, pipeline }: Connections, runId: number, options: CompletionOptions): Promise<CompletionPlan> {
  const run = await readRun(owner, runId);
  if (!run) throw new Error(`Run ${runId} does not exist`);
  const { settings } = run;
  if (run.status !== "finished") throw new Error(`Run ${runId} is ${run.status}: carry it on with pnpm bench --resume ${runId} first`);
  if (settings.reviewSweep) throw new Error(`Run ${runId} is complete already: publish it with pnpm bench:publish ${runId}`);
  const notTaken = completionProblem(settings);
  if (notTaken) throw new Error(`Run ${runId} cannot be completed: ${notTaken}`);
  if (options.commit.endsWith("-dirty")) throw new Error("The working tree has uncommitted changes: commit them, or set them aside, so the run records the code that completed it");
  const liveDepth = settings.criteriaCheck?.depth ?? 0;
  if (!SWEEP_DEPTHS.some((depth) => depth === options.depth) || options.depth > liveDepth) throw new Error(`The depth must be one of ${SWEEP_DEPTHS.join(" or ")}, and no deeper than the run's review`);

  const rows = (
    await owner.selectFrom("bench.result").select(["brief_id", "detail", "usage"]).where("run_id", "=", runId).where("pipeline", "=", HAIKU).execute()
  ).map((row) => ({ ...row, usage: z.array(ProviderCall).parse(row.usage) }));
  // Expected: each Haiku check at the mean tokens of this run's live Haiku checks, at the batch price.
  const liveChecks = rows.flatMap((row) => splitCalls(row.usage).checks);
  const haikuUsage = liveChecks.length === 0 ? null : meanUsage(liveChecks);
  const haikuExpected = haikuUsage && anthropicCostUsd(CHECK_SETTINGS.haiku.model, haikuUsage, "batch");
  const sonnet = haikuUsage ? await sonnetPerHaiku(owner, haikuUsage) : { ratio: null, source: "unknown, as the run has no live Haiku check" };
  const expectedPerCheck = { haiku: haikuExpected, sonnet: haikuExpected !== null && sonnet.ratio !== null ? haikuExpected * sonnet.ratio : null };

  const briefs: BriefWork[] = [];
  const batches: Batch[] = [];
  for (const brief of settings.briefs) {
    const row = rows.find((candidate) => candidate.brief_id === brief.id);
    if (!row) throw new Error(`Run ${runId} has no Haiku full funnel result for ${brief.id}`);
    const detail = SearchDetail.parse(row.detail);
    const order = detail.reachable;
    if (!order || !detail.requestsHash) throw new Error(`Run ${runId} was saved before a full funnel kept its whole order and its requests: run the live step again`);
    if (detail.checked.some((person, i) => person.personId !== order[i])) throw new Error(`Run ${runId}'s review of ${brief.id} did not read its order from the top`);
    const rule = BRIEFS.find((known) => known.id === brief.id && known.sentence === brief.sentence)?.rule;
    if (!rule) throw new Error(`Brief ${brief.id} has changed since run ${runId}, or this code does not have it`);
    // The checks must send what the live review sent, or would have sent had it read on: the same
    // settings, prompt, criteria and records, for the same people in the same order.
    const records = await readRecords(pipeline, order);
    const ordered = order.map((personId) => {
      const record = records.get(personId);
      if (!record) throw new Error(`Person ${personId} has no visible record`);
      return record;
    });
    if (checkRequestsHash(CHECK_SETTINGS.haiku, brief.sentence, detail.criteria, ordered) !== detail.requestsHash) {
      throw new Error(
        `The Haiku checks of ${brief.id} would not send what run ${runId}'s live review could have: the check's settings or prompt, ` +
          `or the records, have changed since. Check out the run's commit, ${settings.commit}, or run the live step again`,
      );
    }
    briefs.push({ briefId: brief.id, rule, answerKey: await answerKey(owner, brief.id, settings.people), detail, usage: row.usage, order });

    for (const model of MODELS) {
      const [from, to] = model === "haiku" ? [detail.checked.length, Math.min(options.depth, order.length)] : [0, Math.min(FIRST, order.length)];
      for (let start = Math.floor(from / PART) * PART; start < to; start += PART) {
        let pending = ordered.slice(Math.max(start, from), Math.min(start + PART, to)).map((record) => ({
          customId: `${brief.id}-${record.personId}`,
          query: brief.sentence,
          criteria: detail.criteria,
          record,
        }));
        for (let round = 1; pending.length > 0; round++) {
          const name = `${model}-${brief.id}-${start / PART + 1}-${round}`;
          const statePath = join(options.folder, `${name}.json`);
          const state = await readBatchState(statePath);
          const perCheck = expectedPerCheck[model];
          batches.push({
            model,
            briefId: brief.id,
            items: pending,
            statePath,
            resultsPath: join(options.folder, `${name}.jsonl`),
            mostUsd: maxBatchCostUsd(CHECK_SETTINGS[model], pending),
            expectedUsd: perCheck === null ? null : pending.length * perCheck,
            state: state === null ? "new" : state.settled ? "settled" : "sent",
          });
          if (!state?.settled) break;
          if (!state.unanswered) throw new Error(`${statePath} was saved without the requests it left unanswered`);
          const unanswered = new Set(state.unanswered);
          pending = pending.filter((item) => unanswered.has(item.customId));
        }
      }
    }
  }
  // Sonnet's batches are planned either way, so a completion begun with Sonnet is not carried on
  // without it: what its batches sent cost would be spent for nothing. Begun without it, carrying
  // on with it collects Haiku's batches by their ids and pays for none twice.
  if (options.withoutSonnet && batches.some((batch) => batch.model === "sonnet" && batch.state !== "new")) {
    throw new Error(`Run ${runId}'s completion has sent Sonnet's batches already: carry it on with Sonnet, without --without-sonnet, so none is paid for in vain`);
  }
  const planned = options.withoutSonnet ? batches.filter((batch) => batch.model === "haiku") : batches;

  // Each batch sent is in the ledger. More there than saved here means they were sent from another
  // checkout, and sending them again would pay twice.
  const { paid } = await owner
    .selectFrom("spend")
    .select(({ fn }) => fn.countAll<number>().as("paid"))
    .where("job", "=", options.job.name)
    .where((eb) => eb.or([eb("settled_at", "is", null), eb("cost_usd", ">", 0)]))
    .executeTakeFirstOrThrow();
  const saved = planned.filter((batch) => batch.state !== "new").length;
  if (Number(paid) > saved) {
    throw new Error(
      `The spend ledger holds ${Number(paid)} batches under job ${options.job.name}, but ${options.folder} has ${saved}: ` +
        "run this from the checkout that sent them, whose folder holds their ids, or they would be sent and paid for again",
    );
  }

  // A batch reserves its most before it is sent, and batches go out while what is left covers them,
  // so the job finishes if the checks cost about what is expected. With nothing to expect from,
  // every batch is needed at its most. Batches sent before are collected first, which frees what
  // they hold less what they cost, so the room is what is left once they settle as expected.
  const budget = options.job.budgetUsd;
  if (budget === undefined) throw new Error(`Job ${options.job.name} has no budget`);
  const cap = PROVIDER_CAP_USD.anthropic ?? Infinity;
  const roomUsd = Math.min(budget - (await jobSpentUsd(owner, options.job.name)), cap - (await spentUsd(owner, "anthropic")));
  const { held } = await owner
    .selectFrom("spend")
    .select(({ fn }) => fn.coalesce(fn.sum<number>("reserved_usd"), sql<number>`0`).as("held"))
    .where("job", "=", options.job.name)
    .where("settled_at", "is", null)
    .executeTakeFirstOrThrow();
  const heldUsd = Number(held);
  const sentCostUsd = planned.filter((batch) => batch.state === "sent").reduce((sum, batch) => sum + (batch.expectedUsd ?? batch.mostUsd), 0);
  const unsent = planned.filter((batch) => batch.state === "new");
  const neededUsd = unsent.reduce((sum, batch) => sum + (batch.expectedUsd ?? batch.mostUsd), 0) + Math.max(0, ...unsent.map((batch) => batch.mostUsd));
  const problem =
    neededUsd > roomUsd + heldUsd - sentCostUsd
      ? `The batches not sent yet need ${usd(neededUsd)}, but ${usd(roomUsd + heldUsd - sentCostUsd)} is left under job ${options.job.name}'s budget of ${usd(budget)} ` +
        `and Anthropic's cap of ${usd(cap)}, once those sent before settle as expected: raise --budget, or the cap if the account allows it`
      : null;
  return { runId, settings, depth: options.depth, withoutSonnet: options.withoutSonnet, briefs, batches: planned, liveChecks: liveChecks.length, sonnetSource: sonnet.source, roomUsd, heldUsd, neededUsd, problem };
}

// The plan as the owner reads it before paying: totals only, so no test brief's size is shown.
export function planLines(plan: CompletionPlan): string[] {
  const total = (batches: Batch[]) => {
    const checks = batches.reduce((sum, batch) => sum + batch.items.length, 0);
    const expected = batches.every((batch) => batch.expectedUsd !== null) ? usd(batches.reduce((sum, batch) => sum + (batch.expectedUsd ?? 0), 0)) : "unknown";
    return `${checks} checks in ${batches.length} batches, expected ${expected}, at most ${usd(batches.reduce((sum, batch) => sum + batch.mostUsd, 0))}`;
  };
  const of = (model: Model) => plan.batches.filter((batch) => batch.model === model);
  const sent = plan.batches.filter((batch) => batch.state !== "new").length;
  return [
    `Completing run ${plan.runId} by the batch API, at half price, on its ${plan.briefs.length} briefs:`,
    `  Haiku, from where adaptive review stopped down to ${plan.depth} a brief: ${total(of("haiku"))}`,
    plan.withoutSonnet ? "  Sonnet: left out by --without-sonnet; it is in none of the test plan's comparisons" : `  Sonnet, the first ${FIRST} people of each brief: ${total(of("sonnet"))}`,
    `  In all: ${total(plan.batches)}`,
    `  Expected: Haiku's from the mean tokens of the run's ${plan.liveChecks} live Haiku checks${plan.withoutSonnet ? "" : `; Sonnet's ${plan.sonnetSource}`}. At most: every check using its whole token limit.`,
    `  ${sent} batches were sent before and hold ${usd(plan.heldUsd)} reserved: they are collected first, which frees it.`,
    `  The rest need ${usd(plan.neededUsd)}: their expected cost, and room to reserve the dearest at its most. ${usd(plan.roomUsd)} is left now.`,
    `  Every brief's answer key holds ${STORED_DEPTH} people or fewer: ${plan.briefs.every((brief) => brief.answerKey.length <= STORED_DEPTH) ? "yes" : "no"}.`,
  ];
}

type BatchResult = Awaited<ReturnType<typeof batchCheck>>;

// Sends the plan's batches and waits for them all. One sent before is collected: it is reserved
// already. A new one goes out only while what is left covers its most, and takes that from it; one
// that ends gives back what it did not spend. Otherwise it waits for one in flight to end, and fails
// only when none is. The spend ledger checks every reservation again.
async function sendBatches(
  owner: Kysely<Database>,
  plan: CompletionPlan,
  options: CompletionOptions & { fetch: typeof globalThis.fetch; apiKey: string; sleep?: (ms: number) => Promise<void> },
): Promise<Map<Batch, BatchResult>> {
  const done = new Map<Batch, BatchResult>();
  const failures: unknown[] = [];
  const waiting = [...plan.batches];
  const inFlight = new Set<Promise<void>>();
  let roomUsd = plan.roomUsd;
  while (waiting.length > 0) {
    const next = waiting[0];
    const isNew = next.state === "new";
    if (!isNew || next.mostUsd <= roomUsd) {
      waiting.shift();
      if (isNew) roomUsd -= next.mostUsd;
      const deps = { ...options, ledger: owner, settings: CHECK_SETTINGS[next.model], statePath: next.statePath, resultsPath: next.resultsPath };
      const flight: Promise<void> = batchCheck(deps, next.items).then(
        (result) => {
          done.set(next, result);
          if (isNew) roomUsd += next.mostUsd - result.calls.reduce((sum, call) => sum + call.costUsd, 0);
        },
        (error: unknown) => void failures.push(error),
      );
      inFlight.add(flight);
      // flight never rejects: its error is kept in failures. This only takes it off the list.
      void flight.finally(() => inFlight.delete(flight));
    } else if (inFlight.size > 0) {
      await Promise.race(inFlight);
    } else {
      failures.push(new BudgetExceededError(`A batch that reserves up to ${usd(next.mostUsd)} does not fit in the ${usd(roomUsd)} left`));
      break;
    }
  }
  await Promise.all(inFlight);
  if (failures.length > 0) {
    throw new AggregateError(failures, `${failures.length} batches did not finish. Those sent are kept in ${options.folder}: run the same command again to pick them up, paying for nothing twice`);
  }
  return done;
}

type Verdict = { check: PersonCheck; call: ProviderCall | undefined };

// Every person's answered check, with its call, from all the rounds of their part, by model and
// brief. While any request is unanswered it throws, so nothing is saved: the next run sends those
// again. Refused and cut-off replies are answers, kept as such, and never pass.
function readVerdicts(plan: CompletionPlan, results: Map<Batch, BatchResult>): Map<string, Map<number, Verdict>> {
  const verdicts = new Map<string, Map<number, Verdict>>();
  for (const batch of plan.batches) {
    const result = results.get(batch);
    if (!result) throw new Error(`Batch ${batch.statePath} has no result`);
    const unanswered = new Set(result.unanswered);
    const ofBrief = verdicts.get(`${batch.model} ${batch.briefId}`) ?? new Map<number, Verdict>();
    for (const item of batch.items) {
      const check = result.checks.get(item.customId);
      if (unanswered.has(item.customId) || !check) continue;
      ofBrief.set(item.record.personId, { check, call: result.calls.find((call) => call.personId === item.record.personId) });
    }
    verdicts.set(`${batch.model} ${batch.briefId}`, ofBrief);
  }
  const missing = new Set(
    plan.batches.flatMap((batch) =>
      batch.items.filter((item) => !verdicts.get(`${batch.model} ${batch.briefId}`)?.has(item.record.personId)).map((item) => `${batch.model} ${item.customId}`),
    ),
  );
  if (missing.size > 0) {
    throw new Error(
      `${missing.size} checks got no answer: they expired, errored or were left out of their batch. Run the same command again to send them again. ` +
        "The answered ones are not paid for twice, and nothing is saved until every check has an answer",
    );
  }
  return verdicts;
}

type Completion = { sweeps: { briefId: string; recallByDepth: string }[]; sonnetRows: Insertable<Database["bench.result"]>[]; settings: RunSettings };

// Scores everything from the verdicts, with no paid call: both reviews of Haiku's order, the review
// depth sweep, Sonnet's rows, each model's agreement with the hidden facts, and the run's settings.
function scoreCompletion(plan: CompletionPlan, verdicts: Map<string, Map<number, Verdict>>, hidden: HiddenFacts, commit: string): Completion {
  const check = plan.settings.criteriaCheck;
  if (!check) throw new Error(`Run ${plan.runId} has no criteria check settings`);
  const facts = truthFacts(hidden);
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
  const sweeps: Completion["sweeps"] = [];
  const sonnetRows: Completion["sonnetRows"] = [];
  for (const work of plan.briefs) {
    const { order, answerKey: key, detail } = work;
    // The order is everyone the live review could reach: the whole pool when that is fewer.
    const knownDepth = order.length < check.depth ? Infinity : order.length;
    const verdictsOf = (model: Model) => verdicts.get(`${model} ${work.briefId}`) ?? new Map<number, Verdict>();
    const checkedBy = (model: Model, people: number[]): CheckedPerson[] =>
      people.map((personId) => {
        const verdict = verdictsOf(model).get(personId);
        if (!verdict) throw new Error(`No ${model} check of person ${personId} for ${work.briefId}`);
        return { ...verdict.check, rank: 0, passesMustHaves: passesMustHaves(detail.criteria, verdict.check) };
      });
    const passesOf = (people: CheckedPerson[]) => new Set(people.filter((person) => person.passesMustHaves).map((person) => person.personId));
    const { retrieval, checks: liveCalls } = splitCalls(work.usage);
    const retrievalCostUsd = retrieval.reduce((sum, call) => sum + call.costUsd, 0);

    // Haiku: adaptive review's verdicts, then the batch's on the people past where it stopped.
    const swept = order.slice(detail.checked.length, plan.depth);
    const haikuChecked = [...detail.checked, ...checkedBy("haiku", swept)];
    const haikuPasses = passesOf(haikuChecked);
    sweepCostUsd += swept.reduce((sum, personId) => sum + (verdictsOf("haiku").get(personId)?.call?.costUsd ?? 0), 0);
    // What the fixed review's search would have cost live: its retrieval, and each of its people's
    // check at the live price, twice the batch price. Unknown if a check's call was not kept by person.
    const liveCostOf = new Map(liveCalls.flatMap((call) => (call.personId === undefined ? [] : [[call.personId, call.costUsd] as const])));
    const firstCosts = order.slice(0, FIRST).map((personId) => {
      const batchCall = verdictsOf("haiku").get(personId)?.call;
      return liveCostOf.get(personId) ?? (batchCall ? 2 * batchCall.costUsd : null);
    });
    const fixedCostUsd = firstCosts.every((cost) => cost !== null) ? retrievalCostUsd + firstCosts.reduce((sum, cost) => sum + cost, 0) : null;
    sweeps.push({
      briefId: work.briefId,
      recallByDepth: JSON.stringify({
        points: POINTS.filter((reviewed) => reviewed <= plan.depth).map((reviewed) => ({ reviewed, recall: recallAt(DEPTH, reviewRanking(order, haikuPasses, reviewed), key) })),
        fixed: reviewScores(reviewRanking(order, haikuPasses, FIRST), key, Math.min(FIRST, order.length), knownDepth, fixedCostUsd),
        adaptive: reviewScores(
          reviewRanking(order, passesOf(detail.checked), detail.checked.length),
          key,
          detail.checked.length,
          knownDepth,
          work.usage.reduce((sum, call) => sum + call.costUsd, 0),
        ),
      }),
    });
    const haikuFirst = { ...detail, checked: haikuChecked.slice(0, FIRST) };
    haikuAgreement[work.briefId] = agreementOf(haikuFirst, searchTruth(haikuFirst, work.rule, facts));

    if (plan.withoutSonnet) continue;
    // Sonnet: the first 50, ranked as a fixed review ranks them. Its search reuses Haiku's parse and
    // embedding, so it counts their cost too. Its checks are at batch price, and it has no latency:
    // latency_ms cannot be null, so it holds 0, which no page reads for a pipeline in batchPipelines.
    const sonnetChecked = checkedBy("sonnet", order.slice(0, FIRST));
    const ranking = reviewRanking(order, passesOf(sonnetChecked), FIRST);
    const rankOf = new Map(ranking.map((personId, i) => [personId, i + 1]));
    const sonnetDetail = SearchDetail.parse({
      ...detail,
      checked: sonnetChecked.map((person) => ({ ...person, rank: rankOf.get(person.personId) ?? 0 })),
      stoppedAtLimit: false,
      timing: undefined,
    });
    const truth = searchTruth(sonnetDetail, work.rule, facts);
    sonnetAgreement[work.briefId] = agreementOf(sonnetDetail, truth);
    const top = ranking.slice(0, DEPTH);
    const usage = [...retrieval, ...order.slice(0, FIRST).flatMap((personId) => verdictsOf("sonnet").get(personId)?.call ?? [])];
    sonnetRows.push({
      run_id: plan.runId,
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
      detail: JSON.stringify(sonnetDetail),
      criteria_truth: JSON.stringify(CriteriaTruth.parse(truth)),
      r_precision: rPrecision(ranking, key, knownDepth),
    });
  }

  const reviewSweep = { depth: plan.depth, api: "batch" as const, costUsd: sweepCostUsd, commit };
  const settings: RunSettings = plan.withoutSonnet
    ? { ...plan.settings, reviewSweep, modelAgreement: { [HAIKU]: haikuAgreement }, sonnetLeftOut: true }
    : {
        ...plan.settings,
        pipelines: [...plan.settings.pipelines, SONNET],
        // Sonnet's model settings beside Haiku's; it read the first 50 of each brief, not the review above.
        criteriaCheck: { ...check, pipelines: { ...check.pipelines, [SONNET]: CHECK_SETTINGS.sonnet } },
        batchPipelines: [...(plan.settings.batchPipelines ?? []), SONNET],
        reviewSweep,
        modelAgreement: { [HAIKU]: haikuAgreement, [SONNET]: sonnetAgreement },
      };
  return { sweeps, sonnetRows, settings };
}

// Saves the completion in one transaction, so a run is either complete or untouched.
async function saveCompletion(owner: Kysely<Database>, runId: number, { sweeps, sonnetRows, settings }: Completion): Promise<void> {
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
    if (sonnetRows.length > 0) await trx.insertInto("bench.result").values(sonnetRows).execute();
    await trx.updateTable("bench.run").set({ settings: JSON.stringify(settings) }).where("id", "=", runId).execute();
  });
}

// Completes the run: collects the batches sent before, which spends nothing new and frees what they
// hold, then plans the rest and refuses what the budget cannot cover, sends them, reads the verdicts,
// scores them and saves the result, holding the benchmark's lock throughout, so two copies started
// together cannot both send the batches.
export async function completeRun(
  db: Connections,
  runId: number,
  options: CompletionOptions & { fetch: typeof globalThis.fetch; apiKey: string; hidden: HiddenFacts; sleep?: (ms: number) => Promise<void> },
): Promise<void> {
  await holdingBenchLock(db.owner, async (owner) => {
    let plan = await planCompletion({ owner, pipeline: db.pipeline }, runId, options);
    const sent = plan.batches.filter((batch) => batch.state === "sent");
    if (sent.length > 0) {
      options.job.log(`Collecting the ${sent.length} batches sent before, before anything else is sent.`);
      await sendBatches(owner, { ...plan, batches: sent }, options);
      plan = await planCompletion({ owner, pipeline: db.pipeline }, runId, options);
    }
    for (const line of planLines(plan)) options.job.log(line);
    if (plan.problem) throw new BudgetExceededError(plan.problem);
    const results = await sendBatches(owner, plan, options);
    const completion = scoreCompletion(plan, readVerdicts(plan, results), options.hidden, options.commit);
    await saveCompletion(owner, runId, completion);
    const sonnetCostUsd = completion.sonnetRows.reduce((sum, row) => sum + row.cost_usd, 0);
    options.job.log(
      `Saved run ${runId}'s completion: Haiku's batch checks cost ${usd(completion.settings.reviewSweep?.costUsd ?? 0)}` +
        (plan.withoutSonnet ? "; Sonnet was left out." : `, Sonnet's searches ${usd(sonnetCostUsd)} with the parses and embeddings they reuse.`),
    );
  });
}
