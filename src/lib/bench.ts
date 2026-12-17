import { sql, type Kysely } from "kysely";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { BRIEFS, type Brief, type Rule } from "./briefs";
import { CheckSettings, checkRequest, maxCheckCostUsd, type CriteriaChecker } from "./criteria-check";
import { criteriaTruth, factAgreement, searchTruth, seatMeets, truthFacts, type TruthFacts } from "./criteria-truth";
import type { Database, PipelineDatabase, SiteDatabase } from "./db";
import type { HiddenFacts } from "./facts";
import { REVIEWS, reviewRanking, type Review } from "./full-funnel";
import { FUNNEL_SETTINGS, FunnelSettings } from "./funnel";
import { PARSE_EFFORT, PARSE_MODEL, type Criterion, type QueryParser } from "./funnel-criteria";
import { HiveCheckSettings } from "./judge-hive";
import { NOTES_MODEL } from "./notes-hive";
import { isFullFunnel, isPipelineName, PIPELINE_NAMES, pipelineLabel, search, type FullFunnelName, type PipelineName } from "./pipelines";
import { Accepted, Findings, JevOnRun, ModelAgreement, Reading, rPrecision, type AcceptedReasons, type AcceptedTotals, type Finding } from "./results";
import { CriteriaTruth, SearchDetail, type CheckedPerson } from "./search-detail";
import { PROVIDER_CAP_USD, usd } from "./spend";
import type { Voyage } from "./voyage";

// How many people each pipeline returns per brief: recall is measured in the top 100.
export const DEPTH = 100;

// How many of the answer key appear in the top k of the ranking.
export function foundIn(k: number, ranking: number[], answerKey: number[]): number {
  const top = new Set(ranking.slice(0, k));
  return answerKey.filter((id) => top.has(id)).length;
}

// Share of the answer key that appears in the top k of the ranking.
export function recallAt(k: number, ranking: number[], answerKey: number[]): number {
  if (answerKey.length === 0) throw new Error("Recall is undefined for an empty answer key");
  return foundIn(k, ranking, answerKey) / answerKey.length;
}

// Share of the top k places that hold an answer-key person. A ranking shorter than k counts its
// empty places as misses.
export function precisionAt(k: number, ranking: number[], answerKey: number[]): number {
  const key = new Set(answerKey);
  return ranking.slice(0, k).filter((id) => key.has(id)).length / k;
}

const RunSettings = z.object({
  commit: z.string().nullable(),
  firm: z.object({ seed: z.number(), people: z.number() }),
  depth: z.number(),
  // The people every pipeline searched and every answer key was cut to, or null for the whole
  // firm. Runs saved before this was recorded searched the whole firm.
  people: z.array(z.number()).nullable().default(null),
  pipelines: z.array(z.string()),
  briefs: z.array(z.object({ id: z.string(), set: z.enum(["dev", "test"]), family: z.number(), sentence: z.string() })),
  // The funnel's depths and weights, and the model and effort that parsed its queries, when the run includes it.
  funnel: FunnelSettings.extend({ parseModel: z.string(), parseEffort: z.string() }).optional(),
  // How the criteria check reads each ranking (see Review), and the model, effort, thinking and
  // token limits of each full funnel in the run. Runs saved before pages checked the top depth people at once.
  criteriaCheck: z
    .object({
      pageSize: z.number().optional(),
      emptyPages: z.number().optional(),
      depth: z.number(),
      pipelines: z.record(z.string(), z.union([CheckSettings, HiveCheckSettings])),
    })
    .optional(),
  // The pipelines whose model calls went through the batch API, whose latency is not measured.
  batchPipelines: z.array(z.string()).optional(),
  // Saved by pnpm bench:complete (src/lib/bench-complete.ts): how deep the Haiku check read every
  // brief, through the batch API, what those batch checks cost in all, and the commit that ran them.
  reviewSweep: z.object({ depth: z.number(), api: z.literal("batch"), costUsd: z.number(), commit: z.string() }).optional(),
  // Also saved by it: each full funnel's agreement with the hidden facts on each brief, over its
  // first 50 people, the same people for both models, so the two are compared like for like.
  modelAgreement: ModelAgreement.optional(),
  // Saved by pnpm bench:complete --without-sonnet: the owner chose to leave the Sonnet full funnel
  // out, so the pages and publishing read its absence as that choice, not as a missing pipeline.
  sonnetLeftOut: z.literal(true).optional(),
  // Saved when the run finishes: for each live full funnel, by brief, how many of the answer key were
  // in the order its review could reach, so the page can tell who the search never ranked from who
  // the review did not get to. Runs saved before have none.
  rightInReach: z.record(z.string(), z.record(z.string(), z.number())).optional(),
  // The chunks and embeddings the run searched, as dataHash gives them. Older runs have none.
  data: z.string().nullable().default(null),
  // How many DeepSeek full funnel searches ran at once, after every other search, when the run
  // includes it. Older runs ran every search one at a time.
  deepseekAtOnce: z.number().optional(),
  // Saved by pnpm bench:publish: how many people each full funnel's check accepted wrongly, and
  // the reasons written by hand for one of them. Older runs have none.
  accepted: Accepted.optional(),
  // Also saved by it: for each full funnel, which scored searches it read into exactly the right
  // must-haves (readExactly). Older runs have none.
  reading: Reading.optional(),
  // Saved by pnpm jev --store: Jev 1.16's check of the people one full funnel's check read. Older
  // runs have none.
  jev: JevOnRun.optional(),
  // When the run was carried on after it stopped, once for each time.
  resumedAt: z.array(z.string()).default([]),
  // Voyage requests that got no answer, over every attempt at the run. Their cost is in the spend
  // ledger at its maximum, not in any search's cost.
  lostRequests: z.number().default(0),
});
export type RunSettings = z.infer<typeof RunSettings>;

// people limits the run to those people, such as the 200-person sample; null runs the whole firm.
// review is how the full funnels' criteria check reads each ranking, the adaptive review when left out.
export type BenchmarkPlan = { briefs: Brief[]; pipelines: PipelineName[]; commit: string | null; people: number[] | null; review?: Review };

// A full funnel needs its criteria checker, and the firm's hidden facts to score the check against.
type Connections = {
  owner: Kysely<Database>;
  pipeline: Kysely<PipelineDatabase>;
  voyage?: Voyage;
  parse?: QueryParser;
  checkers?: Partial<Record<FullFunnelName, CriteriaChecker>>;
  hidden?: HiddenFacts;
};

// Any number would do: it names the benchmark's lock among the database's advisory locks.
const BENCH_LOCK = 51_840;
// Searched once by each pipeline, untimed, before a run's searches. It is not a brief, so no
// brief's own pages are read into memory for it.
export const WARM_UP_QUERY = "an experienced leader open to a new role";
// A full funnel's warm-up checks one person.
export const WARM_UP_REVIEW: Review = { pageSize: 1, emptyPages: 1, depth: 1 };
// How many of the DeepSeek full funnel's searches run at once, after every other search.
export const DEEPSEEK_AT_ONCE = 3;

// Runs every brief through every pipeline and saves the scored run. Pipelines search with their
// own connection; the answer keys are read and the scores written with the owner's. A run limited
// to some people searches only them in every pipeline and scores against the part of each answer
// key among them.
export async function runBenchmark(connections: Connections, plan: BenchmarkPlan, log: (line: string) => void = () => {}): Promise<number> {
  // Such a run could never be published: Sonnet's live row would be adaptive review's, which the
  // test plan compares on nothing, and pnpm bench:complete adds Sonnet only to a run without it.
  const review = plan.review ?? REVIEWS.adaptive;
  if (plan.briefs.some((brief) => brief.set === "test") && plan.pipelines.includes("full_funnel_sonnet") && review.pageSize < review.depth) {
    throw new Error("A test run cannot review adaptively on Sonnet: leave full_funnel_sonnet out, and pnpm bench:complete adds it by batch, or use --review fixed");
  }
  return holdingBenchLock(connections.owner, async (owner) => {
    const firm = await owner.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirst();
    if (!firm) throw new Error("There is no firm in the database: run pnpm generate first");
    // In id order: the notes sample, for one, lists answer-key people first, and the pipelines and
    // the saved settings must not see that.
    const people = plan.people?.toSorted((a, b) => a - b) ?? null;
    const settings: RunSettings = {
      commit: plan.commit,
      firm,
      depth: DEPTH,
      people,
      pipelines: plan.pipelines,
      briefs: plan.briefs.map(({ id, set, family, sentence }) => ({ id, set, family, sentence })),
      ...(usesFunnel(plan.pipelines) ? { funnel: funnelSettings() } : {}),
      ...criteriaCheckSettings(plan.pipelines, connections, plan.review ?? REVIEWS.adaptive),
      ...(plan.pipelines.includes("full_funnel_deepseek") ? { deepseekAtOnce: DEEPSEEK_AT_ONCE } : {}),
      batchPipelines: [],
      data: await dataHash(owner),
      resumedAt: [],
      lostRequests: 0,
    };
    await checkReady(owner, settings);
    const { id } = await owner
      .insertInto("bench.run")
      .values({ settings: JSON.stringify(settings) })
      .returning("id")
      .executeTakeFirstOrThrow();
    await runSearches({ ...connections, owner }, id, settings, log);
    return id;
  });
}

// Carries on a run that stopped part way, from the results it saved: only the searches it has no
// result for are run. It must be the same code and data, so every result in a run comes from one
// commit and one set of chunks and embeddings.
export async function resumeBenchmark(connections: Connections, runId: number, commit: string, log: (line: string) => void = () => {}): Promise<void> {
  await holdingBenchLock(connections.owner, async (owner) => {
    const run = await readRun(owner, runId);
    if (!run) throw new Error(`Run ${runId} does not exist`);
    if (run.status === "finished") throw new Error(`Run ${runId} is finished: there is nothing to carry on`);
    const { settings } = run;
    if (commit.endsWith("-dirty")) throw new Error("The working tree has uncommitted changes: commit them, or set them aside, before carrying on a run");
    if (settings.commit !== commit) throw new Error(`Run ${runId} ran the code at ${settings.commit}, not ${commit}: check that commit out to carry it on`);
    const firm = await owner.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirst();
    if (firm?.seed !== settings.firm.seed || firm.people !== settings.firm.people) {
      throw new Error(`Run ${runId} searched another firm than the one in the database now`);
    }
    const pipelines = settings.pipelines.filter(isPipelineName);
    if (!isDeepStrictEqual(settings.funnel, usesFunnel(pipelines) ? funnelSettings() : undefined)) {
      throw new Error(`Run ${runId} ran the funnel with other settings than this code's: start a new run`);
    }
    const review = settings.criteriaCheck && savedReview(settings.criteriaCheck);
    if (!isDeepStrictEqual(settings.criteriaCheck, review && criteriaCheckSettings(pipelines, connections, review).criteriaCheck)) {
      throw new Error(`Run ${runId} ran the criteria check with other settings than these: start a new run`);
    }
    if (settings.data !== (await dataHash(owner))) {
      throw new Error(`The chunks or embeddings have changed since run ${runId} started, or it did not record them: start a new run`);
    }
    await checkReady(owner, settings);

    const resumed = { ...settings, resumedAt: [...settings.resumedAt, new Date().toISOString()] };
    await owner
      .updateTable("bench.run")
      .set({ status: "running", finished_at: null, settings: JSON.stringify(resumed) })
      .where("id", "=", runId)
      .execute();
    await runSearches({ ...connections, owner }, runId, resumed, log);
  });
}

const funnelSettings = () => ({ ...FUNNEL_SETTINGS, parseModel: PARSE_MODEL, parseEffort: PARSE_EFFORT });
const usesFunnel = (pipelines: PipelineName[]) => pipelines.some((name) => name === "funnel" || isFullFunnel(name));

// The criteria check's settings for the run's full funnels: the review, and each one's model from
// its checker. It refuses a full funnel with no checker, or with no hidden facts to score its check against.
// It refuses a review whose one search could pass Anthropic's cap: a Claude review reserves each page at
// its most before paying for it, and a check of an empty record reserves the least a check can. The
// DeepSeek checker reserves each call only as it starts, so it has no such page to refuse.
function criteriaCheckSettings(pipelines: PipelineName[], { checkers, hidden }: Connections, review: Review): Pick<RunSettings, "criteriaCheck"> {
  const fullFunnels = pipelines.filter(isFullFunnel);
  if (fullFunnels.length === 0) return {};
  if (!hidden) throw new Error("Scoring the criteria check needs the firm's hidden facts");
  const models: NonNullable<RunSettings["criteriaCheck"]>["pipelines"] = {};
  for (const name of fullFunnels) {
    const checker = checkers?.[name];
    if (!checker) throw new Error(`The ${pipelineLabel(name)} pipeline needs a criteria checker`);
    const { settings } = checker;
    models[name] = settings;
    if (settings.model === NOTES_MODEL) continue;
    const leastCheck = maxCheckCostUsd(settings, checkRequest(settings, "", [], { personId: 0, name: "", headline: "", parts: [] }), "standard");
    const cap = PROVIDER_CAP_USD.anthropic;
    if (cap !== undefined && review.depth * leastCheck > cap) {
      throw new Error(
        `A review of up to ${review.depth} people on ${pipelineLabel(name)} could reserve ${usd(review.depth * leastCheck)} or more in one search, more than Anthropic's cap of ${usd(cap)}: choose the fixed review, or leave that pipeline out`,
      );
    }
  }
  return { criteriaCheck: { ...review, pipelines: models } };
}

// The review a run saved. Only runs saved before the review had pages lack its page size and page
// count, and they ran at an older commit, so this code never carries one on.
function savedReview({ pageSize, emptyPages, depth }: NonNullable<RunSettings["criteriaCheck"]>): Review {
  if (pageSize === undefined || emptyPages === undefined) throw new Error("The run was saved before the criteria check read in pages: start a new run");
  return { pageSize, emptyPages, depth };
}

export async function readRun(owner: Kysely<Database>, runId: number): Promise<{ status: string; settings: RunSettings } | null> {
  const run = await owner.selectFrom("bench.run").select(["status", "settings"]).where("id", "=", runId).executeTakeFirst();
  return run ? { status: run.status, settings: RunSettings.parse(run.settings) } : null;
}

// Runs work while holding the benchmark's lock, so only one benchmark runs against the database at
// a time: a second could carry on the same run, or slow the first one's searches. It is a session
// advisory lock, which Postgres lets go when the session ends, so a process that dies leaves no
// lock behind. work gets the locked connection and writes the run through it, so a run whose
// connection drops, taking the lock with it, stops at its next write. It needs a connection that
// keeps its session, as Neon's direct host does; its pooled host (-pooler), in transaction mode, would not.
export async function holdingBenchLock<T>(owner: Kysely<Database>, work: (owner: Kysely<Database>) => Promise<T>): Promise<T> {
  return owner.connection().execute(async (session) => {
    const { rows } = await sql<{ locked: boolean }>`select pg_try_advisory_lock(${BENCH_LOCK}::bigint) as locked`.execute(session);
    if (!rows[0]?.locked) throw new Error("Another benchmark is running against this database: wait for it to end, then run this again");
    try {
      return await work(session);
    } finally {
      await sql`select pg_advisory_unlock(${BENCH_LOCK}::bigint)`.execute(session);
    }
  });
}

// A hash of every chunk's id and text, and of which texts have an embedding. An embedding is never
// replaced, only added or deleted, so the same hash means the same chunks and embeddings.
export async function dataHash(owner: Kysely<Database>): Promise<string> {
  const { hash } = await owner
    .selectNoFrom(
      sql<string>`md5(
        (select coalesce(string_agg(chunk_id || ' ' || encode(body_hash, 'hex'), ',' order by chunk_id), '') from visible.chunk_search)
        || ';' ||
        (select coalesce(string_agg(encode(body_hash, 'hex'), ',' order by body_hash), '') from visible.chunk_embedding)
      )`.as("hash"),
    )
    .executeTakeFirstOrThrow();
  return hash;
}

// Refuses, before anything is saved or paid for, a run that could not score fairly.
async function checkReady(owner: Kysely<Database>, settings: RunSettings): Promise<void> {
  const { people } = settings;
  if (people !== null) {
    const empty: string[] = [];
    for (const brief of settings.briefs) if ((await answerKey(owner, brief.id, people)).length === 0) empty.push(brief.id);
    if (empty.length > 0) {
      throw new Error(`${empty.join(", ")} ${empty.length === 1 ? "has" : "have"} no answer-key person among the ${people.length} people in play: leave them out of the run`);
    }
  }
  // vector_people joins each chunk to its embedding, so a chunk with none would drop out of Vector
  // and Hybrid silently and lower their scores.
  if (settings.pipelines.some((name) => name !== "keyword")) {
    const { missing } = await owner
      .selectFrom("visible.chunk_search as chunk")
      .select(sql<number>`count(distinct chunk.body_hash)::int`.as("missing"))
      .where(sql<boolean>`(${people}::integer[] is null or chunk.person_id = any(${people}::integer[]))`)
      .where(sql<boolean>`not exists (select from visible.chunk_embedding as embedding where embedding.body_hash = chunk.body_hash)`)
      .executeTakeFirstOrThrow();
    if (missing > 0) {
      throw new Error(`${missing} chunk ${missing === 1 ? "text" : "texts"} of the people in play ${missing === 1 ? "has" : "have"} no embedding: run pnpm embed for them first`);
    }
  }
}

// A full funnel's R-precision from its whole order, so it is known past the top 100 it stores: the
// order is everyone its review could reach, and the whole pool when that is fewer than it could.
export function wholeRPrecision(detail: SearchDetail, review: Review, answerKey: number[]): number | null {
  const order = detail.reachable;
  if (!order) throw new Error("The search did not keep its whole order");
  const passes = new Set(detail.checked.filter((person) => person.passesMustHaves).map((person) => person.personId));
  return rPrecision(reviewRanking(order, passes, detail.checked.length), answerKey, order.length < review.depth ? Infinity : order.length);
}

// The brief's answer key, cut to the people in play when the run is limited to some.
export async function answerKey(owner: Kysely<Database>, briefId: string, people: number[] | null): Promise<number[]> {
  const rows = await owner.selectFrom("hidden.answer_key").select("person_id").where("brief_id", "=", briefId).execute();
  const inPlay = people === null ? null : new Set(people);
  return rows.map((row) => row.person_id).filter((id) => inPlay === null || inPlay.has(id));
}

// Runs each search of the run that has no saved result yet, saving its scores as soon as it
// returns, then marks the run finished. A run that stops part way is marked failed and keeps what
// it saved. Either way the run records how many Voyage requests got no answer. owner is the locked
// session, which Kysely hands one query at a time, so DeepSeek's queries on it queue, never overlap.
async function runSearches({ owner, pipeline, voyage, parse, checkers, hidden }: Connections, id: number, settings: RunSettings, log: (line: string) => void): Promise<void> {
  const { people } = settings;
  const review = settings.criteriaCheck && savedReview(settings.criteriaCheck);
  const facts = hidden && review ? truthFacts(hidden) : null;
  const pipelines = settings.pipelines.map((saved) => {
    if (!isPipelineName(saved)) throw new Error(`Run ${id} names a pipeline this code does not have: ${saved}`);
    return saved;
  });
  const lostAtStart = voyage?.lostRequests() ?? 0;
  const withLostRequests = (finished: Partial<RunSettings> = {}) =>
    JSON.stringify({ ...settings, ...finished, lostRequests: settings.lostRequests + (voyage?.lostRequests() ?? 0) - lostAtStart });
  const keys = new Map<string, number[]>();
  const rightInReach: NonNullable<RunSettings["rightInReach"]> = {};
  try {
    const saved = await owner.selectFrom("bench.result").select(["brief_id", "pipeline", "cost_usd"]).where("run_id", "=", id).execute();
    const done = new Set(saved.map((row) => `${row.brief_id} ${row.pipeline}`));
    let spent = saved.reduce((sum, row) => sum + row.cost_usd, 0);
    if (saved.length > 0) {
      log(`Carrying on run ${id}: ${saved.length} of ${settings.briefs.length * pipelines.length} searches were saved before it stopped, costing ${usd(spent)}.`);
    }

    // BM25's word statistics come from its index, which only a vacuum brings up to date, so
    // without this Keyword could score with stale counts, or with counts that change mid-run when
    // autovacuum runs. A vacuum cannot run inside a transaction; owner is a plain session here.
    await sql`vacuum visible.chunk_search`.execute(owner);

    // One untimed search by each pipeline first, so no timed search pays for opening the
    // connection or for reading from disk tables that the next searches find in memory. A full
    // funnel checks only one person in it: that reads the record tables and caches the check's
    // instructions, as a running service would have them, for a fraction of a cent.
    let warmUpCost = 0;
    for (const name of pipelines) {
      const warmUp = { pipeline: name, query: WARM_UP_QUERY, limit: DEPTH, review: WARM_UP_REVIEW, ...(people === null ? {} : { people }) };
      const result = await search(pipeline, warmUp, { voyage, parse, checkers });
      warmUpCost += result.usage.costUsd;
    }
    log(`Warmed up with one untimed search by each pipeline, costing ${usd(warmUpCost)}; that is in the spend ledger, not in the run total.`);

    // Each brief starts with the next pipeline, so no pipeline always runs right after the same
    // other one, finding in memory what that one read.
    const searches: { brief: RunSettings["briefs"][number]; key: number[]; name: PipelineName }[] = [];
    for (const [place, brief] of settings.briefs.entries()) {
      const key = await answerKey(owner, brief.id, people);
      if (key.length === 0) throw new Error(`Brief ${brief.id} has no answer key: run pnpm generate with this brief`);
      keys.set(brief.id, key);
      const first = place % pipelines.length;
      for (const name of [...pipelines.slice(first), ...pipelines.slice(0, first)]) {
        if (!done.has(`${brief.id} ${name}`)) searches.push({ brief, key, name });
      }
    }

    const runSearch = async ({ brief, key, name }: (typeof searches)[number]) => {
      const request = { pipeline: name, query: brief.sentence, limit: DEPTH, review, ...(people === null ? {} : { people }) };
      const result = await search(pipeline, request, { voyage, parse, checkers });
      const ranking = result.people.map((person) => person.personId);
      const scores = {
        found_in_top_100: foundIn(100, ranking, key),
        recall_at_100: recallAt(100, ranking, key),
        precision_at_10: precisionAt(10, ranking, key),
        precision_at_30: precisionAt(30, ranking, key),
      };
      // The scorer reads hidden facts; the pipeline that made the detail never could.
      let truth: CriteriaTruth | null = null;
      if (result.detail && facts && result.detail.checked.length > 0) {
        const rule = BRIEFS.find((known) => known.id === brief.id)?.rule;
        if (!rule) throw new Error(`Brief ${brief.id} is not in this code's briefs`);
        truth = searchTruth(result.detail, rule, facts);
      }
      await owner
        .insertInto("bench.result")
        .values({
          run_id: id,
          brief_id: brief.id,
          pipeline: name,
          answer_key_size: key.length,
          ...scores,
          latency_ms: result.latencyMs,
          cost_usd: result.usage.costUsd,
          usage: JSON.stringify(result.usage.calls),
          ranked_person_ids: ranking,
          // Parsed on the way in, so only the shape the site reads is ever stored.
          detail: result.detail ? JSON.stringify(SearchDetail.parse(result.detail)) : null,
          criteria_truth: truth ? JSON.stringify(CriteriaTruth.parse(truth)) : null,
          r_precision: result.detail?.reachable && review ? wholeRPrecision(result.detail, review, key) : rPrecision(ranking, key),
          // The Haiku full funnel's recall by review depth is saved by pnpm bench:complete, once
          // the people past where its review stopped have been checked too.
        })
        .execute();
      const tokens = result.usage.calls.reduce((sum, call) => sum + call.inputTokens + call.outputTokens, 0);
      spent += result.usage.costUsd;
      log(
        `${brief.id} ${pipelineLabel(name)}: answer key ${key.length}, recall in top 100 ${percent(scores.recall_at_100)}, ` +
          `precision in top 10 ${percent(scores.precision_at_10)}, in top 30 ${percent(scores.precision_at_30)}, ` +
          `${result.latencyMs.toFixed(0)} ms, ${tokens} tokens, ${usd(result.usage.costUsd)}; run total ${usd(spent)}`,
      );
      if (result.detail && truth) log(`  ${checkSummary(result.detail, truth)}`);
    };

    // DeepSeek's searches go last: each starts with a retrieval and record reads on the same
    // database, which beside the others would skew their latency. Then they wait on Hive nearly all
    // their time, so DEEPSEEK_AT_ONCE run at once. After a failure none starts; those in flight
    // finish, and are saved if they complete, before the first error is thrown.
    for (const next of searches.filter(({ name }) => name !== "full_funnel_deepseek")) await runSearch(next);
    const deepseek = searches.filter(({ name }) => name === "full_funnel_deepseek");
    const errors: unknown[] = [];
    const lane = async () => {
      while (errors.length === 0) {
        const next = deepseek.shift();
        if (!next) return;
        try {
          await runSearch(next);
        } catch (error) {
          errors.push(error);
        }
      }
    };
    await Promise.all(Array.from({ length: DEEPSEEK_AT_ONCE }, lane));
    if (errors.length > 0) throw errors[0];

    // The run's agreement with the hidden facts, per full funnel, and the answer-key people each
    // review could reach, over every search it saved, including those saved before a stop.
    const judged = await owner.selectFrom("bench.result").select(["brief_id", "pipeline", "detail", "criteria_truth"]).where("run_id", "=", id).execute();
    const byPipeline = new Map<string, { agree: number; scored: number }>();
    for (const row of judged) {
      if (row.detail === null) continue;
      const detail = SearchDetail.parse(row.detail);
      const key = keys.get(row.brief_id);
      if (!key) throw new Error(`Run ${id} has a result for ${row.brief_id}, which is not among its briefs`);
      if (detail.reachable) rightInReach[row.pipeline] = { ...rightInReach[row.pipeline], [row.brief_id]: foundIn(detail.reachable.length, detail.reachable, key) };
      if (row.criteria_truth === null) continue;
      const total = byPipeline.get(row.pipeline) ?? { agree: 0, scored: 0 };
      for (const field of factAgreement(detail, CriteriaTruth.parse(row.criteria_truth))) {
        total.agree += field.agree;
        total.scored += field.scored;
      }
      byPipeline.set(row.pipeline, total);
    }
    if (byPipeline.size > 0) {
      const totals = [...byPipeline].map(([name, total]) => {
        const agreement = total.scored === 0 ? "nothing scored" : `${percent(total.agree / total.scored)} (${total.agree} of ${total.scored} verdicts)`;
        return `${pipelineLabel(name)} ${agreement}`;
      });
      log(`Agreement with the hidden facts over the run: ${totals.join(", ")}.`);
    }
  } catch (error) {
    await owner
      .updateTable("bench.run")
      .set({ status: "failed", finished_at: new Date(), settings: withLostRequests() })
      .where("id", "=", id)
      .execute()
      .catch((markError: unknown) => {
        throw new AggregateError([error, markError], `Run ${id} stopped part way and could not be marked failed`);
      });
    throw error;
  }
  await owner
    .updateTable("bench.run")
    .set({ status: "finished", finished_at: new Date(), settings: withLostRequests(Object.keys(rightInReach).length > 0 ? { rightInReach } : {}) })
    .where("id", "=", id)
    .execute();
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

// One line on a full funnel's criteria check: how many people it checked, how many it could not,
// how many passes lacked a quote in the record, and how often its verdicts agreed with the hidden facts.
function checkSummary(detail: SearchDetail, truth: CriteriaTruth): string {
  const notChecked = detail.checked.filter((person) => person.outcome !== "checked");
  const unproven = detail.checked.flatMap((person) => person.results).filter((result) => result.unproven).length;
  const agreement = factAgreement(detail, truth);
  const scored = agreement.reduce((sum, field) => sum + field.scored, 0);
  const agree = agreement.reduce((sum, field) => sum + field.agree, 0);
  const fields = agreement.map((field) => `${field.field} ${field.agree}/${field.scored}`).join(", ");
  const problems = notChecked.map((person) => `${person.personId} ${person.outcome}`).join(", ");
  return (
    `criteria check: ${detail.checked.length} people, ${detail.checked.filter((person) => person.passesMustHaves).length} pass every must-have; ` +
    `${scored === 0 ? "nothing scored" : `${percent(agree / scored)} agree with the hidden facts (${fields})`}; ` +
    `${unproven} unproven passes; ${notChecked.length} not checked${problems ? ` (${problems})` : ""}` +
    (detail.timing ? `; ${detail.timing.retrievalMs.toFixed(0)} ms retrieval, ${detail.timing.readMs.toFixed(0)} ms reading records, ${detail.timing.checkMs.toFixed(0)} ms checking` : "")
  );
}

// What a published run must have searched: every test brief through every pipeline.
export const WHOLE_RUN = { briefs: BRIEFS.filter((brief) => brief.set === "test").map((brief) => brief.id), pipelines: [...PIPELINE_NAMES] };

// Over a full funnel's searches, everyone its check read, past the first 100 too: who it accepted,
// by passing every must-have, and who of them is not in the search's answer key; and the
// answer-key people it read, and who of them it did not accept, a failed check included.
export function tallyAccepted(searches: { checked: Pick<CheckedPerson, "personId" | "passesMustHaves">[]; answerKey: number[] }[]): AcceptedTotals {
  const totals = { searches: searches.length, searchesNoneWrong: 0, accepted: 0, acceptedWrongly: 0, rightRead: 0, rightTurnedDown: 0 };
  const rightShares: number[] = [];
  for (const { checked, answerKey } of searches) {
    const key = new Set(answerKey);
    const accepted = checked.filter((person) => person.passesMustHaves);
    const wrongly = accepted.filter((person) => !key.has(person.personId)).length;
    const right = checked.filter((person) => key.has(person.personId));
    totals.accepted += accepted.length;
    totals.acceptedWrongly += wrongly;
    if (wrongly === 0) totals.searchesNoneWrong += 1;
    if (accepted.length > 0) rightShares.push(1 - wrongly / accepted.length);
    totals.rightRead += right.length;
    totals.rightTurnedDown += right.filter((person) => !person.passesMustHaves).length;
  }
  const averageRightShare = rightShares.length === 0 ? null : rightShares.reduce((sum, share) => sum + share, 0) / rightShares.length;
  return { ...totals, averageRightShare };
}

// Whether a search's must-haves, applied to every person's hidden facts, pick exactly the answer
// key. The job must-haves are checked in full, held together in one job; the others are judged by
// the brief's own condition of the same kind (criteriaTruth), so their wording counts as understood,
// and one whose truth cannot be told rules nobody out.
export function readExactly(criteria: Criterion[], rule: Rule, facts: TruthFacts, answerKey: number[]): boolean {
  const jobMustHaves = criteria.filter((criterion) => criterion.mustHave && criterion.kind === "structured");
  const picked = [...facts.people.values()].filter((person) => {
    if (jobMustHaves.length > 0 && !person.seats.some((seat) => jobMustHaves.every((criterion) => seatMeets(criterion, seat, facts.companies)))) return false;
    const truth = criteriaTruth(criteria, person, rule, facts);
    return criteria.every((criterion, i) => !criterion.mustHave || criterion.kind === "structured" || truth[i] !== false);
  });
  const key = new Set(answerKey);
  return picked.length === key.size && picked.every((person) => key.has(person.id));
}

// Makes a finished run of the whole test set, on the whole firm, the one the site shows, with its
// findings. It saves in the run's settings how many people each full funnel's check accepted
// wrongly, with the reasons written for one of them, whose counts must add up to its total, and,
// given the firm's hidden facts, which searches each full funnel read into the wrong must-haves. The Sonnet full funnel may be missing only when pnpm bench:complete left it out by choice.
// The database also allows at most one published run, and only a finished one. whole is
// what counts as the whole run, which only a test of the publishing itself makes smaller.
export async function publishRun(
  owner: Kysely<Database>,
  runId: number,
  {
    findings,
    wronglyAccepted,
    hidden,
    whole = WHOLE_RUN,
  }: { findings?: Finding[]; wronglyAccepted?: AcceptedReasons; hidden?: HiddenFacts & { seed: number }; whole?: { briefs: string[]; pipelines: string[] } } = {},
): Promise<void> {
  await owner.transaction().execute(async (trx) => {
    const run = await trx.selectFrom("bench.run").select(["status", "settings"]).where("id", "=", runId).executeTakeFirst();
    if (!run) throw new Error(`Run ${runId} does not exist`);
    if (run.status !== "finished") throw new Error(`Run ${runId} is ${run.status}, not finished, so it cannot be published`);
    const settings = RunSettings.parse(run.settings);
    if (settings.people !== null) throw new Error(`Run ${runId} searched only a sample of the firm, so it cannot be published`);
    if (settings.briefs.some((brief) => brief.set === "dev")) throw new Error(`Run ${runId} searched dev briefs, which were tuned on, so it cannot be published`);
    const adaptive = settings.criteriaCheck?.pageSize !== undefined && settings.criteriaCheck.pageSize < settings.criteriaCheck.depth;
    if (settings.pipelines.includes("full_funnel_haiku") && adaptive && !settings.reviewSweep) {
      throw new Error(
        `Run ${runId} lacks its second step: the batch checks past adaptive review, and Sonnet's unless it is left out with --without-sonnet. ` +
          `See what they cost with pnpm bench:complete ${runId} --plan --budget D, run them without --plan, then publish`,
      );
    }
    const missingBriefs = whole.briefs.filter((id) => !settings.briefs.some((brief) => brief.id === id));
    const missingPipelines = whole.pipelines.filter(
      (name) => !settings.pipelines.includes(name) && !(name === "full_funnel_sonnet" && settings.sonnetLeftOut),
    );
    if (missingBriefs.length > 0 || missingPipelines.length > 0) {
      throw new Error(
        `Run ${runId} searched ${whole.briefs.length - missingBriefs.length} of the ${whole.briefs.length} test briefs, ` +
          `${missingPipelines.length === 0 ? "with every pipeline" : `without ${missingPipelines.join(", ")}`}: only a whole test run can be published`,
      );
    }
    if (hidden && (hidden.seed !== settings.firm.seed || hidden.people.length !== settings.firm.people)) {
      throw new Error(`Run ${runId} searched another firm than the hidden facts given`);
    }
    const facts = hidden && truthFacts(hidden);
    const totals: Record<string, AcceptedTotals> = {};
    const reading: Reading = {};
    for (const name of settings.pipelines.filter((saved) => isPipelineName(saved) && isFullFunnel(saved))) {
      const rows = await trx.selectFrom("bench.result").select(["brief_id", "detail"]).where("run_id", "=", runId).where("pipeline", "=", name).orderBy("brief_id").execute();
      const searches = [];
      const misread = [];
      for (const row of rows) {
        const detail = SearchDetail.parse(row.detail);
        const key = await answerKey(trx, row.brief_id, settings.people);
        searches.push({ checked: detail.checked, answerKey: key });
        const brief = BRIEFS.find((known) => known.id === row.brief_id);
        if (!brief) throw new Error(`Run ${runId} has a result for brief ${row.brief_id}, which this code does not have`);
        if (facts && !readExactly(detail.criteria, brief.rule, facts, key)) misread.push(row.brief_id);
      }
      totals[name] = tallyAccepted(searches);
      if (facts) reading[name] = { searches: rows.length, misread };
    }
    const reasons = wronglyAccepted ?? null;
    if (reasons) {
      const total = totals[reasons.pipeline];
      if (!total) throw new Error(`Run ${runId} has no full funnel ${reasons.pipeline} for the reasons to explain`);
      const explained = reasons.reasons.reduce((sum, reason) => sum + reason.people, 0);
      if (explained !== total.acceptedWrongly) {
        throw new Error(`The reasons explain ${explained} people, but ${reasons.pipeline} accepted ${total.acceptedWrongly} wrongly in run ${runId}`);
      }
    }
    if (Object.keys(totals).length > 0) {
      const accepted = Accepted.parse({ totals, reasons });
      const saved = facts ? { accepted, reading: Reading.parse(reading) } : { accepted };
      await trx.updateTable("bench.run").set({ settings: sql`settings || ${JSON.stringify(saved)}::jsonb` }).where("id", "=", runId).execute();
    }
    if (findings) await trx.updateTable("bench.run").set({ findings: JSON.stringify(Findings.parse(findings)) }).where("id", "=", runId).execute();
    await trx.updateTable("bench.run").set({ published: false }).where("published", "=", true).execute();
    await trx.updateTable("bench.run").set({ published: true }).where("id", "=", runId).execute();
  });
}

export type PublishedRun = {
  id: number;
  finishedAt: Date | null;
  settings: RunSettings;
  results: {
    briefId: string;
    pipeline: string;
    answerKeySize: number;
    foundInTop100: number;
    recallAt100: number;
    precisionAt10: number;
    precisionAt30: number;
    latencyMs: number;
    costUsd: number;
    // Whether a full funnel's adaptive review stopped at its limit (SearchDetail.stoppedAtLimit).
    stoppedAtLimit: boolean;
  }[];
};

// Read on every view of Results and Misses, so it reads only what they show: a search's detail is
// hundreds of kilobytes, and the pages need one field of it.
export async function readPublishedRun(site: Kysely<SiteDatabase>): Promise<PublishedRun | null> {
  const run = await site
    .selectFrom("bench.run")
    .select(["id", "finished_at", "settings"])
    .where("published", "=", true)
    .executeTakeFirst();
  if (!run) return null;
  const results = await site
    .selectFrom("bench.result")
    .select([
      "brief_id",
      "pipeline",
      "answer_key_size",
      "found_in_top_100",
      "recall_at_100",
      "precision_at_10",
      "precision_at_30",
      "latency_ms",
      "cost_usd",
      sql<boolean>`coalesce((detail->>'stoppedAtLimit')::boolean, false)`.as("stopped_at_limit"),
    ])
    .where("run_id", "=", run.id)
    .orderBy("brief_id")
    .orderBy("pipeline")
    .execute();
  return {
    id: run.id,
    finishedAt: run.finished_at,
    settings: RunSettings.parse(run.settings),
    results: results.map((row) => ({
      briefId: row.brief_id,
      pipeline: row.pipeline,
      answerKeySize: row.answer_key_size,
      foundInTop100: row.found_in_top_100,
      recallAt100: row.recall_at_100,
      precisionAt10: row.precision_at_10,
      precisionAt30: row.precision_at_30,
      latencyMs: row.latency_ms,
      costUsd: row.cost_usd,
      stoppedAtLimit: row.stopped_at_limit,
    })),
  };
}
