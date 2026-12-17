import { sql, type Kysely } from "kysely";
import type { PipelineDatabase } from "./db";
import type { ProviderCall } from "./spend";
import type { Voyage } from "./voyage";

// Vector, Hybrid and the reranker for the pipelines of those names; the funnel's notes lane uses
// Vector. The funnel does not rerank.

// A chunk counts as matching a query in Vector when its cosine similarity is at least this, the
// way a chunk matches in Keyword when it shares a word: each matching chunk past a person's best
// adds 10%. Set on the dev set over the full firm, where the bonus did not help: 0.65 scored the
// same as no bonus at all, and 0.55 scored worse (docs/providers.md).
export const MATCH_SIMILARITY = 0.65;

export type RankedPerson = { personId: number; score: number };

// People ranked by how close their chunks' embeddings are to the query's.
export async function vector(db: Kysely<PipelineDatabase>, search: { embedding: string; people: number[] | null; limit: number }) {
  const { rows } = await sql<{ person_id: number; score: number }>`
    select * from visible.vector_people(${search.embedding}::extensions.halfvec, ${MATCH_SIMILARITY}, ${search.people}::integer[], ${search.limit})
  `.execute(db);
  return rows;
}

// Keyword and Vector each look laneDepth people deep; their fusion returns the top limit.
export async function hybrid(
  db: Kysely<PipelineDatabase>,
  search: { query: string; embedding: string; people: number[] | null; laneDepth: number; limit: number },
) {
  const { rows } = await sql<{ person_id: number; score: number }>`
    select * from visible.hybrid_people(
      ${search.query}, ${search.embedding}::extensions.halfvec, ${MATCH_SIMILARITY}, ${search.people}::integer[],
      ${search.laneDepth}, ${search.limit}
    )
  `.execute(db);
  return rows;
}

// Reorders people by the reranker's relevance of their whole visible record to the query: every
// chunk of theirs, profile first, then past searches, then notes in order. Ties keep the order given.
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
