import { sql, type Kysely } from "kysely";
import { z } from "zod";
import type { Brief } from "./briefs";
import type { Database, PipelineDatabase, SiteDatabase } from "./db";
import { FUNNEL_SETTINGS, FunnelSettings } from "./funnel";
import { PARSE_EFFORT, PARSE_MODEL, type QueryParser } from "./funnel-criteria";
import { PIPELINE_NAMES, pipelineLabel, search, type PipelineName } from "./pipelines";
import { ProviderCall, usd } from "./spend";
import type { Voyage } from "./voyage";

// How many people each pipeline returns per brief: recall is measured in the top 100.
export const DEPTH = 100;

// Share of the answer key that appears in the top k of the ranking.
export function recallAt(k: number, ranking: number[], answerKey: number[]): number {
  if (answerKey.length === 0) throw new Error("Recall is undefined for an empty answer key");
  const top = new Set(ranking.slice(0, k));
  return answerKey.filter((id) => top.has(id)).length / answerKey.length;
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
});
export type RunSettings = z.infer<typeof RunSettings>;

// people limits the run to those people, such as the 200-person sample; null runs the whole firm.
export type BenchmarkPlan = { briefs: Brief[]; pipelines: PipelineName[]; commit: string | null; people: number[] | null };

type Connections = { owner: Kysely<Database>; pipeline: Kysely<PipelineDatabase>; voyage?: Voyage; parse?: QueryParser };

// Runs every brief through every pipeline and saves the scored run. Pipelines search with their
// own connection; the answer keys are read and the scores written with the owner's. A run limited
// to some people searches only them in every pipeline and scores against the part of each answer
// key among them.
export async function runBenchmark(connections: Connections, plan: BenchmarkPlan, log: (line: string) => void = () => {}): Promise<number> {
  const { owner } = connections;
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
    ...(plan.pipelines.includes("funnel") ? { funnel: { ...FUNNEL_SETTINGS, parseModel: PARSE_MODEL, parseEffort: PARSE_EFFORT } } : {}),
  };
  await checkReady(owner, settings);
  const { id } = await owner
    .insertInto("bench.run")
    .values({ settings: JSON.stringify(settings) })
    .returning("id")
    .executeTakeFirstOrThrow();
  await runSearches(connections, id, settings, new Set(), log);
  return id;
}

// Carries on a run that stopped part way, from the results it saved: only the searches it has no
// result for are run. It must be the same code, so every result in a run comes from one commit.
export async function resumeBenchmark(connections: Connections, runId: number, commit: string, log: (line: string) => void = () => {}): Promise<void> {
  const { owner } = connections;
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
  await checkReady(owner, settings);

  const saved = await owner.selectFrom("bench.result").select(["brief_id", "pipeline"]).where("run_id", "=", runId).execute();
  const done = new Set(saved.map((row) => `${row.brief_id} ${row.pipeline}`));
  log(`Carrying on run ${runId}: ${done.size} of ${settings.briefs.length * settings.pipelines.length} searches were saved before it stopped.`);
  await owner.updateTable("bench.run").set({ status: "running", finished_at: null }).where("id", "=", runId).execute();
  await runSearches(connections, runId, settings, done, log);
}

export async function readRun(owner: Kysely<Database>, runId: number): Promise<{ status: string; settings: RunSettings } | null> {
  const run = await owner.selectFrom("bench.run").select(["status", "settings"]).where("id", "=", runId).executeTakeFirst();
  return run ? { status: run.status, settings: RunSettings.parse(run.settings) } : null;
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
      .selectFrom("visible.chunk as chunk")
      .select(sql<number>`count(distinct chunk.body)::int`.as("missing"))
      .where(sql<boolean>`(${people}::integer[] is null or chunk.person_id = any(${people}::integer[]))`)
      .where(sql<boolean>`not exists (
        select from visible.chunk_embedding as embedding where embedding.body_hash = sha256(convert_to(chunk.body, 'UTF8'))
      )`)
      .executeTakeFirstOrThrow();
    if (missing > 0) {
      throw new Error(`${missing} chunk ${missing === 1 ? "text" : "texts"} of the people in play ${missing === 1 ? "has" : "have"} no embedding: run pnpm embed for them first`);
    }
  }
}

// The brief's answer key, cut to the people in play when the run is limited to some.
async function answerKey(owner: Kysely<Database>, briefId: string, people: number[] | null): Promise<number[]> {
  const rows = await owner.selectFrom("hidden.answer_key").select("person_id").where("brief_id", "=", briefId).execute();
  const inPlay = people === null ? null : new Set(people);
  return rows.map((row) => row.person_id).filter((id) => inPlay === null || inPlay.has(id));
}

// Runs each search of the run that is not done yet, saving its scores as soon as it returns, then
// marks the run finished. A run that stops part way is marked failed and keeps what it saved.
async function runSearches(
  { owner, pipeline, voyage, parse }: Connections,
  id: number,
  settings: RunSettings,
  done: Set<string>,
  log: (line: string) => void,
): Promise<void> {
  const { people } = settings;
  const pipelines = settings.pipelines.map((saved) => {
    const name = PIPELINE_NAMES.find((known) => known === saved);
    if (!name) throw new Error(`Run ${id} names a pipeline this code does not have: ${saved}`);
    return name;
  });
  try {
    // Opens the pipeline's connection first, so the first search is not timed with the cost of
    // connecting, which a running server pays once, not per search.
    await sql`select 1`.execute(pipeline);
    let spent = 0;
    for (const brief of settings.briefs) {
      const key = await answerKey(owner, brief.id, people);
      if (key.length === 0) throw new Error(`Brief ${brief.id} has no answer key: run pnpm generate with this brief`);
      for (const name of pipelines) {
        if (done.has(`${brief.id} ${name}`)) continue;
        const request = { pipeline: name, query: brief.sentence, limit: DEPTH, ...(people === null ? {} : { people }) };
        const result = await search(pipeline, request, { voyage, parse });
        const ranking = result.people.map((person) => person.personId);
        const scores = {
          recall_at_100: recallAt(100, ranking, key),
          precision_at_10: precisionAt(10, ranking, key),
          precision_at_30: precisionAt(30, ranking, key),
        };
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
          })
          .execute();
        const tokens = result.usage.calls.reduce((sum, call) => sum + call.inputTokens + call.outputTokens, 0);
        spent += result.usage.costUsd;
        log(
          `${brief.id} ${pipelineLabel(name)}: answer key ${key.length}, recall in top 100 ${percent(scores.recall_at_100)}, ` +
            `precision in top 10 ${percent(scores.precision_at_10)}, in top 30 ${percent(scores.precision_at_30)}, ` +
            `${result.latencyMs.toFixed(0)} ms, ${tokens} tokens, ${usd(result.usage.costUsd)}; run total ${usd(spent)}`,
        );
      }
    }
  } catch (error) {
    await owner
      .updateTable("bench.run")
      .set({ status: "failed", finished_at: new Date() })
      .where("id", "=", id)
      .execute()
      .catch((markError: unknown) => {
        throw new AggregateError([error, markError], `Run ${id} stopped part way and could not be marked failed`);
      });
    throw error;
  }
  await owner.updateTable("bench.run").set({ status: "finished", finished_at: new Date() }).where("id", "=", id).execute();
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

// Makes this run the one the site shows. The database also enforces both rules: at most one
// published run, and only a finished run can be published.
export async function publishRun(owner: Kysely<Database>, runId: number): Promise<void> {
  await owner.transaction().execute(async (trx) => {
    const run = await trx.selectFrom("bench.run").select("status").where("id", "=", runId).executeTakeFirst();
    if (!run) throw new Error(`Run ${runId} does not exist`);
    if (run.status !== "finished") throw new Error(`Run ${runId} is ${run.status}, not finished, so it cannot be published`);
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
    recallAt100: number;
    precisionAt10: number;
    precisionAt30: number;
    latencyMs: number;
    costUsd: number;
    usage: ProviderCall[];
    rankedPersonIds: number[];
  }[];
};

export async function readPublishedRun(site: Kysely<SiteDatabase>): Promise<PublishedRun | null> {
  const run = await site
    .selectFrom("bench.run")
    .select(["id", "finished_at", "settings"])
    .where("published", "=", true)
    .executeTakeFirst();
  if (!run) return null;
  const results = await site
    .selectFrom("bench.result")
    .selectAll()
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
      recallAt100: row.recall_at_100,
      precisionAt10: row.precision_at_10,
      precisionAt30: row.precision_at_30,
      latencyMs: row.latency_ms,
      costUsd: row.cost_usd,
      usage: z.array(ProviderCall).parse(row.usage),
      rankedPersonIds: row.ranked_person_ids,
    })),
  };
}
