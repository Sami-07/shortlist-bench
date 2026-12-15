import { sql, type Kysely } from "kysely";
import { z } from "zod";
import type { Brief } from "./briefs";
import type { Database, PipelineDatabase, SiteDatabase } from "./db";
import { pipelineLabel, search, type PipelineName } from "./pipelines";
import { usd } from "./spend";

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
  pipelines: z.array(z.string()),
  briefs: z.array(z.object({ id: z.string(), set: z.enum(["dev", "test"]), family: z.number(), sentence: z.string() })),
});
export type RunSettings = z.infer<typeof RunSettings>;

export type BenchmarkPlan = { briefs: Brief[]; pipelines: PipelineName[]; commit: string | null };

// Runs every brief through every pipeline and saves the scored run. Pipelines search with their
// own connection; the answer keys are read and the scores written with the owner's.
export async function runBenchmark(
  { owner, pipeline }: { owner: Kysely<Database>; pipeline: Kysely<PipelineDatabase> },
  plan: BenchmarkPlan,
  log: (line: string) => void = () => {},
): Promise<number> {
  const firm = await owner.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirst();
  if (!firm) throw new Error("There is no firm in the database: run pnpm generate first");
  const settings: RunSettings = {
    commit: plan.commit,
    firm,
    depth: DEPTH,
    pipelines: plan.pipelines,
    briefs: plan.briefs.map(({ id, set, family, sentence }) => ({ id, set, family, sentence })),
  };
  const { id } = await owner
    .insertInto("bench.run")
    .values({ settings: JSON.stringify(settings) })
    .returning("id")
    .executeTakeFirstOrThrow();

  try {
    // Opens the pipeline's connection first, so the first search is not timed with the cost of
    // connecting, which a running server pays once, not per search.
    await sql`select 1`.execute(pipeline);
    for (const brief of plan.briefs) {
      const keyRows = await owner.selectFrom("hidden.answer_key").select("person_id").where("brief_id", "=", brief.id).execute();
      const key = keyRows.map((row) => row.person_id);
      if (key.length === 0) throw new Error(`Brief ${brief.id} has no answer key: run pnpm generate with this brief`);
      for (const name of plan.pipelines) {
        const result = await search(pipeline, { pipeline: name, query: brief.sentence, limit: DEPTH });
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
            ranked_person_ids: ranking,
          })
          .execute();
        log(
          `${brief.id} ${pipelineLabel(name)}: answer key ${key.length}, recall in top 100 ${percent(scores.recall_at_100)}, ` +
            `precision in top 10 ${percent(scores.precision_at_10)}, in top 30 ${percent(scores.precision_at_30)}, ` +
            `${result.latencyMs.toFixed(0)} ms, ${usd(result.usage.costUsd)}`,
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
  return id;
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
      rankedPersonIds: row.ranked_person_ids,
    })),
  };
}
