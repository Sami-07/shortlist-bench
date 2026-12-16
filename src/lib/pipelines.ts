import { sql, type Kysely } from "kysely";
import type { PipelineDatabase } from "./db";
import { funnel } from "./funnel";
import type { Criterion, QueryParser } from "./funnel-criteria";
import { hybrid, MATCH_SIMILARITY, rerank, type RankedPerson } from "./hybrid";
import type { ProviderCall } from "./spend";
import type { Voyage } from "./voyage";

export const PIPELINE_NAMES = ["keyword", "vector", "hybrid", "hybrid_rerank", "funnel"] as const;
export type PipelineName = (typeof PIPELINE_NAMES)[number];
const PIPELINE_LABELS: Record<PipelineName, string> = {
  keyword: "Keyword",
  vector: "Vector",
  hybrid: "Hybrid",
  hybrid_rerank: "Hybrid + rerank",
  funnel: "Funnel retrieval",
};

export function pipelineLabel(name: string): string {
  const known = PIPELINE_NAMES.find((pipeline) => pipeline === name);
  return known ? PIPELINE_LABELS[known] : name;
}

export const HYBRID_LANE_DEPTH = 200;
// How many of Hybrid's top people the reranker reorders; Hybrid + rerank returns at most these.
export const RERANK_DEPTH = 100;

// people limits a search to those people, for a run on a sample; leave it out to search everyone.
export type SearchRequest = { pipeline: PipelineName; query: string; limit: number; people?: number[] };
export type Usage = { costUsd: number; calls: ProviderCall[] };
// latencyMs is the whole search less what each paid call's latency leaves out (see ProviderCall):
// the rate limit comes from the account's tier and the ledger is our bookkeeping, not the pipeline.
// The funnel also returns the criteria it parsed and the people each of its lanes found.
export type SearchResult = {
  pipeline: PipelineName;
  people: RankedPerson[];
  latencyMs: number;
  usage: Usage;
  criteria?: Criterion[];
  lanes?: { structured: number[]; notes: number[] };
};

// What a search may need: a Voyage client for the pipelines that embed or rerank, a query parser
// for the funnel, and a clock for latency, which tests replace.
export type SearchDeps = { voyage?: Voyage; parse?: QueryParser; clock?: () => number };

// The one interface every pipeline shares. The benchmark harness, and later the live search,
// call only this, with a connection that can read the visible record and nothing else.
export async function search(
  db: Kysely<PipelineDatabase>,
  request: SearchRequest,
  { voyage, parse, clock = () => performance.now() }: SearchDeps = {},
): Promise<SearchResult> {
  const started = clock();
  const people = request.people ?? null;
  const calls: ProviderCall[] = [];
  const needVoyage = () => {
    if (!voyage) throw new Error(`The ${pipelineLabel(request.pipeline)} pipeline needs a Voyage client`);
    return voyage;
  };
  const embedQuery = async () => {
    const { embeddings, call } = await needVoyage().embed([request.query], "query");
    calls.push(call);
    return JSON.stringify(embeddings[0]);
  };

  let ranked: { person_id: number; score: number }[];
  let funnelDetails: Pick<SearchResult, "criteria" | "lanes"> = {};
  switch (request.pipeline) {
    case "keyword":
      ranked = (
        await sql<{ person_id: number; score: number }>`
          select * from visible.keyword_people(${request.query}, ${people}::integer[], ${request.limit})
        `.execute(db)
      ).rows;
      break;
    case "vector": {
      const embedding = await embedQuery();
      ranked = (
        await sql<{ person_id: number; score: number }>`
          select * from visible.vector_people(${embedding}::extensions.halfvec, ${MATCH_SIMILARITY}, ${people}::integer[], ${request.limit})
        `.execute(db)
      ).rows;
      break;
    }
    case "hybrid":
      ranked = await hybrid(db, { query: request.query, embedding: await embedQuery(), people, laneDepth: HYBRID_LANE_DEPTH, limit: request.limit });
      break;
    case "hybrid_rerank": {
      const embedding = await embedQuery();
      const top = await hybrid(db, { query: request.query, embedding, people, laneDepth: HYBRID_LANE_DEPTH, limit: Math.min(request.limit, RERANK_DEPTH) });
      ranked = await rerank(db, needVoyage(), request.query, top, calls);
      break;
    }
    case "funnel": {
      if (!parse) throw new Error("The Funnel retrieval pipeline needs a query parser");
      const found = await funnel(db, { query: request.query, limit: request.limit, people }, { voyage: needVoyage(), parse, calls });
      ranked = found.people.map((person) => ({ person_id: person.personId, score: person.score }));
      funnelDetails = { criteria: found.criteria, lanes: found.lanes };
      break;
    }
  }

  const excludedMs = calls.reduce((sum, call) => sum + call.excludedMs, 0);
  return {
    pipeline: request.pipeline,
    people: ranked.map((row) => ({ personId: row.person_id, score: row.score })),
    latencyMs: clock() - started - excludedMs,
    usage: { costUsd: calls.reduce((sum, call) => sum + call.costUsd, 0), calls },
    ...funnelDetails,
  };
}
