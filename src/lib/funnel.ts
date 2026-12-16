import { sql, type Kysely, type RawBuilder } from "kysely";
import { z } from "zod";
import type { PipelineDatabase } from "./db";
import { FIRM_YEAR } from "./facts";
import { PARSE_EFFORT, PARSE_MODEL, type Criterion, type CriterionField, type QueryParser } from "./funnel-criteria";
import { MATCH_SIMILARITY, rerank, type RankedPerson } from "./pipelines";
import type { ProviderCall } from "./spend";
import type { Voyage } from "./voyage";

// Everything about the funnel that can be tuned, in one place. A benchmark run saves it with its
// settings. Tune on the dev briefs only.
export const FunnelSettings = z.object({
  // How many people each lane hands to the merge.
  structuredDepth: z.number(),
  notesDepth: z.number(),
  // How deep Keyword and Vector each look inside the notes lane, which fuses them as Hybrid does.
  notesLaneDepth: z.number(),
  // How many merged people form the pool, and how many of its top the reranker reorders.
  poolSize: z.number(),
  rerankDepth: z.number(),
  // The constant in reciprocal rank fusion: each lane adds 1 / (mergeK + rank).
  mergeK: z.number(),
  // What a soft criterion adds to a work-history row's score in the structured lane when it
  // matches: mustHave or niceToHave. A company detail the record lacks adds unknownShare of that,
  // since it may match.
  boost: z.object({ mustHave: z.number(), niceToHave: z.number(), unknownShare: z.number() }),
  parseModel: z.string(),
  parseEffort: z.string(),
});
export type FunnelSettings = z.infer<typeof FunnelSettings>;

export const FUNNEL_SETTINGS: FunnelSettings = {
  structuredDepth: 200,
  notesDepth: 200,
  notesLaneDepth: 200,
  poolSize: 200,
  rerankDepth: 100,
  mergeK: 60,
  boost: { mustHave: 1, niceToHave: 0.5, unknownShare: 0.5 },
  parseModel: PARSE_MODEL,
  parseEffort: PARSE_EFFORT,
};

export type FunnelRequest = { query: string; limit: number; people: number[] | null };
// calls collects every paid call the search makes, in the order they finish.
export type FunnelDeps = { voyage: Voyage; parse: QueryParser; calls: ProviderCall[] };
export type FunnelResult = {
  // The reranked people first, best first, then the rest of the pool in merged order. A score is
  // the reranker's for the first `reranked` people and the merge score after them.
  people: RankedPerson[];
  reranked: number;
  criteria: Criterion[];
  // The people each lane found, in the lane's order.
  lanes: { structured: number[]; notes: number[] };
};

// The funnel: parse the query into criteria, search a structured lane and a notes lane in
// parallel, merge them into one pool, and rerank the top of the pool.
export async function funnel(
  db: Kysely<PipelineDatabase>,
  request: FunnelRequest,
  deps: FunnelDeps,
  settings: FunnelSettings = FUNNEL_SETTINGS,
): Promise<FunnelResult> {
  const { query, people } = request;

  // 1. Parse the query, and embed it, at the same time.
  const parsing = parseQuery(deps, query);
  const embedding = embedQuery(deps, query);

  // 2. The two lanes. The structured lane starts once the criteria are back, the notes lane once
  // the query is embedded; neither waits for the other.
  const [criteria, structured, notes] = await Promise.all([
    parsing,
    parsing.then((parsed) => structuredLane(db, parsed, people, settings)),
    embedding.then((embedded) => notesLane(db, query, embedded, people, settings)),
  ]);

  // 3. Merge the lanes into one pool.
  const pool = mergeLanes(structured, notes, settings);

  // 4. Rerank the top of the pool.
  const ranked = await rerankTop(db, deps, query, pool, settings);

  return {
    people: ranked.people.slice(0, request.limit),
    reranked: Math.min(ranked.reranked, request.limit),
    criteria,
    lanes: { structured: structured.map((entry) => entry.personId), notes },
  };
}

async function parseQuery(deps: FunnelDeps, query: string): Promise<Criterion[]> {
  const { criteria, call } = await deps.parse(query);
  deps.calls.push(call);
  return criteria;
}

async function embedQuery(deps: FunnelDeps, query: string): Promise<string> {
  const { embeddings, call } = await deps.voyage.embed([query], "query");
  deps.calls.push(call);
  return JSON.stringify(embeddings[0]);
}

// The notes lane: Hybrid over every chunk (profiles, notes and past-search lines) for the whole
// query, with no filter, so it can find people whose work history is stale or incomplete.
async function notesLane(
  db: Kysely<PipelineDatabase>,
  query: string,
  embedding: string,
  people: number[] | null,
  settings: FunnelSettings,
): Promise<number[]> {
  const { rows } = await sql<{ person_id: number }>`
    select person_id from visible.hybrid_people(
      ${query}, ${embedding}::extensions.halfvec, ${MATCH_SIMILARITY}, ${people}::integer[],
      ${settings.notesLaneDepth}, ${settings.notesDepth}
    )
  `.execute(db);
  return rows.map((row) => row.person_id);
}

type StructuredEntry = { personId: number; rank: number };
const HARD_FILTER_FIELDS: CriterionField[] = ["years", "industry"];

// The structured lane: work-history rows with their company records. Must-have years (as overlap)
// and industry are hard filters on the row: those fields are reliable. Every other seat criterion
// only adds to the row's score, because titles and company details are messy: a strict title
// filter would drop the Head of Engineering who is a real VP. A person scores their best row.
// People who tie share the middle rank of their tie, so a large tie, which says little, weighs
// little in the merge.
async function structuredLane(
  db: Kysely<PipelineDatabase>,
  criteria: Criterion[],
  people: number[] | null,
  settings: FunnelSettings,
): Promise<StructuredEntry[]> {
  const seat = criteria.filter((criterion) => criterion.kind === "structured");
  if (seat.length === 0) return [];
  const isHard = (criterion: Criterion) => criterion.mustHave && HARD_FILTER_FIELDS.includes(criterion.field);
  const filters = [sql<boolean>`(${people}::integer[] is null or seat.person_id = any(${people}::integer[]))`];
  filters.push(...seat.filter(isHard).map(rowMatches));
  const boosts = seat.filter((criterion) => !isHard(criterion)).map((criterion) => boost(criterion, settings));
  const score = boosts.length > 0 ? sql.join(boosts, sql` + `) : sql`0::float8`;

  const { rows } = await sql<{ person_id: number; rank: number }>`
    with scored as (
      select seat.person_id, max(${score})::float8 as score
      from visible.work_history as seat
      join visible.company as company on company.id = seat.company_id
      where ${sql.join(filters, sql` and `)}
      group by seat.person_id
    )
    select person_id,
      (rank() over (order by score desc) + (count(*) over (partition by score) - 1) / 2.0)::float8 as rank
    from scored
    order by score desc, person_id
    limit ${settings.structuredDepth}
  `.execute(db);
  return rows.map((row) => ({ personId: row.person_id, rank: row.rank }));
}

// What a soft criterion adds to a row's score.
function boost(criterion: Criterion, settings: FunnelSettings): RawBuilder<number> {
  const weight = criterion.mustHave ? settings.boost.mustHave : settings.boost.niceToHave;
  const missing = missingColumn(criterion);
  if (!missing) return sql<number>`(case when ${rowMatches(criterion)} then ${weight}::float8 else 0::float8 end)`;
  const unknownWeight = weight * settings.boost.unknownShare;
  return sql<number>`(case
    when ${rowMatches(criterion)} then ${weight}::float8
    when ${missing} is null then ${unknownWeight}::float8
    else 0::float8 end)`;
}

// The company record's column for a detail the CRM may lack.
function missingColumn(criterion: Criterion): RawBuilder<unknown> | null {
  if (criterion.field === "funding_stage") return sql`company.stage`;
  if (criterion.field === "ownership") return sql`company.ownership`;
  if (criterion.field === "revenue") return sql`company.revenue`;
  return null;
}

// Whether a work-history row and its company meet a structured criterion.
function rowMatches(criterion: Criterion): RawBuilder<boolean> {
  const { value } = criterion;
  switch (criterion.field) {
    case "years":
      return sql<boolean>`(${sql.join(value.map(heldIn), sql` or `)})`;
    case "function":
      return sql<boolean>`${TITLE_FUNCTION} = any(${value}::text[])`;
    case "level": {
      const headOf = value.includes("VP") || value.includes("SVP");
      return sql<boolean>`${TITLE_LEVEL} = any(${headOf ? [...value, HEAD_OF] : value}::text[])`;
    }
    case "industry":
      return sql<boolean>`company.industry = any(${value}::text[])`;
    case "funding_stage":
      return sql<boolean>`company.stage = any(${value}::text[])`;
    case "ownership":
      return sql<boolean>`company.ownership = any(${value}::text[])`;
    case "revenue":
      return sql<boolean>`company.revenue = any(${value}::text[])`;
    case "headcount":
      return sql<boolean>`company.headcount = any(${value}::text[])`;
    case "headquarters":
      return sql<boolean>`lower(company.hq) = any(${value.map((city) => city.toLowerCase())}::text[])`;
    default:
      throw new Error(`${criterion.field} is not a field of a seat`);
  }
}

// A row held in a window overlaps it; a row with no end year is the current one and runs to today.
function heldIn(years: string): RawBuilder<boolean> {
  if (years === "current") return sql<boolean>`seat.end_year is null`;
  const [from, to] = years.split("-").map(Number);
  return sql<boolean>`(seat.start_year <= ${to}::int and coalesce(seat.end_year, ${FIRM_YEAR}::int) >= ${from}::int)`;
}

// The function and level a job title names, read the way a recruiter reads titles. A CRM's titles
// vary ("VP, Eng", "Head of Engineering", "Chief Technology Officer"), so these are patterns, tried
// in order. "Head of" is its own answer: it counts as VP or SVP.
const HEAD_OF = "Head of";
const TITLE_FUNCTION = sql<string>`case
  when seat.title ~* ${String.raw`\m(engineering|eng|cto|chief technology)\M`} then 'Engineering'
  when seat.title ~* ${String.raw`\m(product|cpo|chief product)\M`} then 'Product'
  when seat.title ~* ${String.raw`\m(sales|cro|chief revenue|chief sales)\M`} then 'Sales'
  when seat.title ~* ${String.raw`\m(marketing|mktg|cmo|chief marketing)\M`} then 'Marketing'
  when seat.title ~* ${String.raw`\m(finance|cfo|chief financial)\M`} then 'Finance'
  when seat.title ~* ${String.raw`\m(customer success|cs|cco|chief customer)\M`} then 'Customer Success'
end`;
const TITLE_LEVEL = sql<string>`case
  when seat.title ~* ${String.raw`\m(chief|cto|cpo|cro|cmo|cfo|cco|ceo|coo)\M`} then 'C-level'
  when seat.title ~* ${String.raw`\m(svp|senior vice president)\M`} then 'SVP'
  when seat.title ~* ${String.raw`\m(vp|vice president)\M`} then 'VP'
  when seat.title ~* ${String.raw`\mhead of\M`} then ${HEAD_OF}
  when seat.title ~* ${String.raw`\m(senior|sr)\M.*\mdirector\M`} then 'Senior Director'
  when seat.title ~* ${String.raw`\mdirector\M`} then 'Director'
end`;

// Reciprocal rank fusion of the two lanes: each adds 1 / (mergeK + rank) for the people it found,
// so someone both lanes found ranks above someone only one found at the same place. Returns the
// pool, best first.
function mergeLanes(structured: StructuredEntry[], notes: number[], settings: FunnelSettings): RankedPerson[] {
  const scores = new Map<number, number>();
  const add = (personId: number, rank: number) => {
    scores.set(personId, (scores.get(personId) ?? 0) + 1 / (settings.mergeK + rank));
  };
  for (const entry of structured) add(entry.personId, entry.rank);
  notes.forEach((personId, index) => add(personId, index + 1));
  return [...scores]
    .map(([personId, score]) => ({ personId, score }))
    .sort((a, b) => b.score - a.score || a.personId - b.personId)
    .slice(0, settings.poolSize);
}

// The reranker reads the top rerankDepth people of the pool; the rest of the pool follows them in
// merged order.
async function rerankTop(
  db: Kysely<PipelineDatabase>,
  deps: FunnelDeps,
  query: string,
  pool: RankedPerson[],
  settings: FunnelSettings,
): Promise<{ people: RankedPerson[]; reranked: number }> {
  const top = pool.slice(0, settings.rerankDepth).map((person) => ({ person_id: person.personId }));
  const reranked = await rerank(db, deps.voyage, query, top, deps.calls);
  const people = [
    ...reranked.map((row) => ({ personId: row.person_id, score: row.score })),
    ...pool.slice(settings.rerankDepth),
  ];
  return { people, reranked: reranked.length };
}
