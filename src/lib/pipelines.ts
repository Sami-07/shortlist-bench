import { sql, type Kysely } from "kysely";
import type { PipelineDatabase } from "./db";
import type { CriteriaChecker, PersonCheck } from "./criteria-check";
import { fullFunnel, type Review } from "./full-funnel";
import { funnel } from "./funnel";
import type { QueryParser } from "./funnel-criteria";
import { hybrid, rerank, vector, type RankedPerson } from "./hybrid";
import type { SearchDetail } from "./search-detail";
import type { ProviderCall } from "./spend";
import type { Voyage } from "./voyage";

export const PIPELINE_NAMES = ["keyword", "vector", "hybrid", "hybrid_rerank", "funnel", "full_funnel_haiku", "full_funnel_sonnet", "full_funnel_deepseek"] as const;
export type PipelineName = (typeof PIPELINE_NAMES)[number];
// One full funnel per model that runs the criteria check. Each search also parses the query itself.
const FULL_FUNNELS = ["full_funnel_haiku", "full_funnel_sonnet", "full_funnel_deepseek"] as const satisfies PipelineName[];
export type FullFunnelName = (typeof FULL_FUNNELS)[number];
export const isFullFunnel = (name: PipelineName): name is FullFunnelName => FULL_FUNNELS.some((full) => full === name);
// The full funnels whose criteria check runs on Claude, under the Anthropic check budget.
export const isClaudeFullFunnel = (name: string) => name === "full_funnel_haiku" || name === "full_funnel_sonnet";
// The names a visitor sees. docs/pipelines.md maps them to the code's names.
const PIPELINE_LABELS: Record<PipelineName, string> = {
  keyword: "Keyword search",
  vector: "Meaning search",
  hybrid: "Hybrid search",
  hybrid_rerank: "Hybrid search + reranker",
  funnel: "Criteria search",
  full_funnel_haiku: "Criteria search + AI check (Claude Haiku)",
  full_funnel_sonnet: "Criteria search + AI check (Claude Sonnet)",
  full_funnel_deepseek: "Criteria search + AI check (DeepSeek)",
};

export const isPipelineName = (name: string): name is PipelineName => PIPELINE_NAMES.some((known) => known === name);

export function pipelineLabel(name: string): string {
  return isPipelineName(name) ? PIPELINE_LABELS[name] : name;
}

export const HYBRID_LANE_DEPTH = 200;
// How many of Hybrid's top people the reranker reorders; Hybrid + rerank returns at most these.
export const RERANK_DEPTH = 100;

// people limits a search to those people, for a run on a sample; leave it out to search everyone.
// review is how a full funnel's criteria check reads the ranking; a full funnel needs one.
export type SearchRequest = { pipeline: PipelineName; query: string; limit: number; people?: number[]; review?: Review };
export type Usage = { costUsd: number; calls: ProviderCall[] };
// latencyMs is how long the search would take without what each paid call's latency leaves out
// (see ProviderCall): the rate limit comes from the account's tier and the ledger is our
// bookkeeping, not the pipeline. The funnels also return what they found beside the ranking.
export type SearchResult = {
  pipeline: PipelineName;
  people: RankedPerson[];
  latencyMs: number;
  usage: Usage;
  detail?: SearchDetail;
};

// What a search may need: a Voyage client for the pipelines that embed or rerank, a query parser
// for the funnels, a criteria checker for each full funnel, a callback that receives each person's
// check as soon as it is done, and a clock for latency, which tests replace.
export type SearchDeps = {
  voyage?: Voyage;
  parse?: QueryParser;
  checkers?: Partial<Record<FullFunnelName, CriteriaChecker>>;
  onCheck?: (check: PersonCheck) => void;
  clock?: () => number;
};

// The one interface every pipeline shares. The benchmark harness, and later the live search,
// call only this, with a connection that can read the visible record and nothing else.
export async function search(
  db: Kysely<PipelineDatabase>,
  request: SearchRequest,
  { voyage, parse, checkers, onCheck, clock = () => performance.now() }: SearchDeps = {},
): Promise<SearchResult> {
  const people = request.people ?? null;
  const needVoyage = () => {
    if (!voyage) throw new Error(`The ${pipelineLabel(request.pipeline)} pipeline needs a Voyage client`);
    return voyage;
  };
  const usage = (calls: ProviderCall[]) => ({ costUsd: calls.reduce((sum, call) => sum + call.costUsd, 0), calls });

  // The funnels run two branches at the same time, so they measure their own latency.
  if (request.pipeline === "funnel") {
    if (!parse) throw new Error("The Funnel retrieval pipeline needs a query parser");
    const found = await funnel(db, { query: request.query, people }, { voyage: needVoyage(), parse, clock });
    const detail = { criteria: found.criteria, lanes: found.lanes, checked: [] };
    return { pipeline: "funnel", people: found.people.slice(0, request.limit), latencyMs: found.latencyMs, usage: usage(found.calls), detail };
  }
  if (isFullFunnel(request.pipeline)) {
    const checker = checkers?.[request.pipeline];
    if (!parse || !checker) throw new Error(`The ${pipelineLabel(request.pipeline)} pipeline needs a query parser and a criteria checker`);
    if (!request.review) throw new Error(`The ${pipelineLabel(request.pipeline)} pipeline needs a review for its criteria check`);
    const found = await fullFunnel(db, { query: request.query, limit: request.limit, people }, { voyage: needVoyage(), parse, checker, onCheck, clock }, undefined, request.review);
    return { pipeline: request.pipeline, people: found.people, latencyMs: found.latencyMs, usage: usage(found.calls), detail: found.detail };
  }

  const started = clock();
  const calls: ProviderCall[] = [];
  const embedQuery = async () => {
    const { embeddings, call } = await needVoyage().embed([request.query], "query");
    calls.push(call);
    return JSON.stringify(embeddings[0]);
  };

  let ranked: { person_id: number; score: number }[];
  switch (request.pipeline) {
    case "keyword":
      ranked = (
        await sql<{ person_id: number; score: number }>`
          select * from visible.keyword_people(${request.query}, ${people}::integer[], ${request.limit})
        `.execute(db)
      ).rows;
      break;
    case "vector":
      ranked = await vector(db, { embedding: await embedQuery(), people, limit: request.limit });
      break;
    case "hybrid":
      ranked = await hybrid(db, { query: request.query, embedding: await embedQuery(), people, laneDepth: HYBRID_LANE_DEPTH, limit: request.limit });
      break;
    case "hybrid_rerank": {
      const embedding = await embedQuery();
      const top = await hybrid(db, { query: request.query, embedding, people, laneDepth: HYBRID_LANE_DEPTH, limit: Math.min(request.limit, RERANK_DEPTH) });
      ranked = await rerank(db, needVoyage(), request.query, top, calls);
      break;
    }
  }

  const excludedMs = calls.reduce((sum, call) => sum + call.excludedMs, 0);
  return {
    pipeline: request.pipeline,
    people: ranked.map((row) => ({ personId: row.person_id, score: row.score })),
    latencyMs: clock() - started - excludedMs,
    usage: usage(calls),
  };
}
