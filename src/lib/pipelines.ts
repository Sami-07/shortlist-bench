import { sql, type Kysely } from "kysely";
import type { PipelineDatabase } from "./db";
import { funnel } from "./funnel";
import type { Criterion, QueryParser } from "./funnel-criteria";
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

// A chunk counts as matching a query in Vector when its cosine similarity is at least this, the
// way a chunk matches in Keyword when it shares a word: each matching chunk past a person's best
// adds 10%. Set on the dev set, where it is about the top 1% of chunks (docs/providers.md).
export const MATCH_SIMILARITY = 0.55;
export const HYBRID_LANE_DEPTH = 200;
// How many of Hybrid's top people the reranker reorders; Hybrid + rerank returns at most these.
export const RERANK_DEPTH = 100;

// people limits a search to those people, for a run on a sample; leave it out to search everyone.
export type SearchRequest = { pipeline: PipelineName; query: string; limit: number; people?: number[] };
export type RankedPerson = { personId: number; score: number };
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

// The one interface every pipeline shares. The benchmark harness, and later the live search,
// call only this, with a connection that can read the visible record and nothing else. Pipelines
// that embed or rerank also need a Voyage client, and the funnel a query parser.
export async function search(
  db: Kysely<PipelineDatabase>,
  request: SearchRequest,
  voyage?: Voyage,
  now: () => number = () => performance.now(),
  parse?: QueryParser,
): Promise<SearchResult> {
  const started = now();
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
      ranked = await hybrid(db, request.query, await embedQuery(), people, request.limit);
      break;
    case "hybrid_rerank": {
      const top = await hybrid(db, request.query, await embedQuery(), people, Math.min(request.limit, RERANK_DEPTH));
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
    latencyMs: now() - started - excludedMs,
    usage: { costUsd: calls.reduce((sum, call) => sum + call.costUsd, 0), calls },
    ...funnelDetails,
  };
}

async function hybrid(db: Kysely<PipelineDatabase>, query: string, embedding: string, people: number[] | null, limit: number) {
  const { rows } = await sql<{ person_id: number; score: number }>`
    select * from visible.hybrid_people(
      ${query}, ${embedding}::extensions.halfvec, ${MATCH_SIMILARITY}, ${people}::integer[], ${HYBRID_LANE_DEPTH}, ${limit}
    )
  `.execute(db);
  return rows;
}

// Reorders people by the reranker's relevance of their whole visible record to the query: every
// chunk of theirs, profile first, then past searches, then notes in order. Ties keep Hybrid's order.
export async function rerank(db: Kysely<PipelineDatabase>, voyage: Voyage, query: string, top: { person_id: number }[], calls: ProviderCall[]) {
  if (top.length === 0) return [];
  const chunks = await db
    .selectFrom("visible.chunk")
    .select(["person_id", "body"])
    .where("person_id", "in", top.map((row) => row.person_id))
    .orderBy("person_id")
    .orderBy(sql`case kind when 'profile' then 0 when 'past_search' then 1 else 2 end`)
    .orderBy("note_seq")
    .orderBy("id")
    .execute();
  const documents = top.map((row) =>
    chunks
      .filter((chunk) => chunk.person_id === row.person_id)
      .map((chunk) => chunk.body)
      .join("\n\n"),
  );
  const { scores, calls: made } = await voyage.rerank(query, documents);
  calls.push(...made);
  return top
    .map((row, place) => {
      const score = scores[place];
      if (score === undefined) throw new Error(`Voyage returned ${scores.length} rerank scores for ${top.length} people`);
      return { person_id: row.person_id, score, place };
    })
    .sort((a, b) => b.score - a.score || a.place - b.place)
    .map(({ person_id, score }) => ({ person_id, score }));
}
