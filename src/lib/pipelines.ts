import { sql, type Kysely } from "kysely";
import type { PipelineDatabase } from "./db";
import type { PaidProvider } from "./spend";

export const PIPELINE_NAMES = ["keyword"] as const;
export type PipelineName = (typeof PIPELINE_NAMES)[number];
const PIPELINE_LABELS: Record<PipelineName, string> = { keyword: "Keyword" };

export function pipelineLabel(name: string): string {
  const known = PIPELINE_NAMES.find((pipeline) => pipeline === name);
  return known ? PIPELINE_LABELS[known] : name;
}

export type SearchRequest = { pipeline: PipelineName; query: string; limit: number };
export type RankedPerson = { personId: number; score: number };
export type Usage = {
  costUsd: number;
  calls: { provider: PaidProvider; model: string; inputTokens: number; outputTokens: number; costUsd: number }[];
};
export type SearchResult = { pipeline: PipelineName; people: RankedPerson[]; latencyMs: number; usage: Usage };

// The one interface every pipeline shares. The benchmark harness, and later the live search,
// call only this, with a connection that can read the visible record and nothing else.
export async function search(db: Kysely<PipelineDatabase>, request: SearchRequest): Promise<SearchResult> {
  const started = performance.now();
  let found: { people: RankedPerson[]; usage: Usage };
  switch (request.pipeline) {
    case "keyword":
      found = await keyword(db, request.query, request.limit);
      break;
  }
  return { pipeline: request.pipeline, ...found, latencyMs: performance.now() - started };
}

// The legacy baseline: Postgres full-text search over chunks, rolled up to people. A recruiter's
// sentence is turned into its stemmed words joined with OR, because requiring every word would
// match almost nobody; ts_rank then puts people who match more of the words, more often, first.
// A person scores their best chunk, plus 10% for each other chunk of theirs that matches.
async function keyword(db: Kysely<PipelineDatabase>, query: string, limit: number) {
  const { rows } = await sql<{ person_id: number; score: number }>`
    with query as (
      select (
        select string_agg(format('%L', lexeme), ' | ')
        from unnest(tsvector_to_array(to_tsvector('english', ${query}))) as lexeme
      )::tsquery as terms
    )
    select chunk.person_id,
      max(ts_rank(to_tsvector('english', chunk.body), query.terms))::float8 * (1 + 0.1 * (count(*) - 1))::float8 as score
    from visible.chunk as chunk, query
    where to_tsvector('english', chunk.body) @@ query.terms
    group by chunk.person_id
    order by score desc, chunk.person_id
    limit ${limit}
  `.execute(db);
  return {
    people: rows.map((row) => ({ personId: row.person_id, score: row.score })),
    usage: { costUsd: 0, calls: [] },
  };
}
