import { sql, type Kysely, type RawBuilder } from "kysely";
import { z } from "zod";
import type { PipelineDatabase } from "./db";
import { FIRM_YEAR } from "./facts";
import type { Criterion, CriterionField, QueryParser } from "./funnel-criteria";
import { hybrid, rerank, type RankedPerson } from "./hybrid";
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
};

export type FunnelRequest = { query: string; limit: number; people: number[] | null };
export type FunnelDeps = { voyage: Voyage; parse: QueryParser; clock: () => number };
export type FunnelResult = {
  // The reranked people first, best first, then the rest of the pool in merged order. A score is
  // the reranker's for the first `reranked` people and the merge score after them.
  people: RankedPerson[];
  reranked: number;
  criteria: Criterion[];
  // The people each lane found, in the lane's order.
  lanes: { structured: number[]; notes: number[] };
  // What the search would take with no excluded waits: the slower of the two branches, then the
  // merge and rerank.
  latencyMs: number;
  calls: ProviderCall[];
};

// The funnel: parse the query into criteria for a structured lane while a notes lane searches the
// whole query, then merge the two lanes into one pool and rerank the top of it.
export async function funnel(
  db: Kysely<PipelineDatabase>,
  request: FunnelRequest,
  deps: FunnelDeps,
  settings: FunnelSettings = FUNNEL_SETTINGS,
): Promise<FunnelResult> {
  const { query, people } = request;

  // 1. Parse the query and 2. search the two lanes, in two branches at the same time: one parses
  // the query and searches the structured lane with its criteria, the other embeds the query and
  // searches the notes lane with it. Neither waits for the other.
  const [structuredBranch, notesBranch] = await Promise.allSettled([
    timed(deps.clock, async (calls) => {
      const { criteria, call } = await deps.parse(query);
      calls.push(call);
      return { criteria, found: await structuredLane(db, criteria, people, settings) };
    }),
    // The notes lane is Hybrid over every chunk for the whole query, with no filter, so it finds
    // people whose work history is stale or incomplete.
    timed(deps.clock, async (calls) => {
      const { embeddings, call } = await deps.voyage.embed([query], "query");
      calls.push(call);
      const embedding = JSON.stringify(embeddings[0]);
      const rows = await hybrid(db, { query, embedding, people, laneDepth: settings.notesLaneDepth, limit: settings.notesDepth });
      return rows.map((row) => row.person_id);
    }),
  ]);
  // Failing only once both branches have settled leaves no paid call running, unrecorded, after the search ends.
  if (structuredBranch.status === "rejected") throw structuredBranch.reason;
  if (notesBranch.status === "rejected") throw notesBranch.reason;
  const structured = structuredBranch.value;
  const notes = notesBranch.value;

  const ranking = await timed(deps.clock, async (calls) => {
    // 3. Merge the lanes into one pool.
    const pool = mergeLanes(structured.value.found, notes.value, settings);

    // 4. Rerank the top of the pool; the rest of the pool follows in merged order.
    const top = pool.slice(0, settings.rerankDepth).map((person) => ({ person_id: person.personId }));
    const reranked = (await rerank(db, deps.voyage, query, top, calls)).map((row) => ({ personId: row.person_id, score: row.score }));
    return { reranked: reranked.length, people: [...reranked, ...pool.slice(settings.rerankDepth)] };
  });

  return {
    people: ranking.value.people.slice(0, request.limit),
    reranked: Math.min(ranking.value.reranked, request.limit),
    criteria: structured.value.criteria,
    lanes: { structured: structured.value.found.map((entry) => entry.personId), notes: notes.value },
    latencyMs: Math.max(structured.latencyMs, notes.latencyMs) + ranking.latencyMs,
    calls: [...structured.calls, ...notes.calls, ...ranking.calls],
  };
}

// Runs part of a search and measures it as search() measures a whole pipeline: from start to end,
// less what its paid calls' latency leaves out (see ProviderCall).
async function timed<T>(clock: () => number, work: (calls: ProviderCall[]) => Promise<T>) {
  const started = clock();
  const calls: ProviderCall[] = [];
  const value = await work(calls);
  return { value, calls, latencyMs: clock() - started - calls.reduce((sum, call) => sum + call.excludedMs, 0) };
}

type StructuredEntry = { personId: number; rank: number };
const HARD_FILTER_FIELDS: CriterionField[] = ["years", "industry"];

// Years and industry are the only hard filters because every row has its years and every company
// its industry. Titles vary and company records lack details, so the rest only add to a row's
// score: a strict title filter would drop the Head of Engineering who is a real VP.
export const isHardFilter = (criterion: Criterion) => criterion.kind === "structured" && criterion.mustHave && HARD_FILTER_FIELDS.includes(criterion.field);

// The people among these with a work-history row that passes every hard filter of the criteria,
// as the structured lane filters rows. The Misses page uses it to show who the filters kept out.
export async function passHardFilters(db: Kysely<PipelineDatabase>, criteria: Criterion[], personIds: number[]): Promise<Set<number>> {
  if (personIds.length === 0) return new Set();
  const filters = [sql<boolean>`seat.person_id = any(${personIds}::integer[])`, ...criteria.filter(isHardFilter).map(rowMatches)];
  const { rows } = await sql<{ person_id: number }>`
    select distinct seat.person_id
    from visible.work_history as seat
    join visible.company as company on company.id = seat.company_id
    where ${sql.join(filters, sql` and `)}
  `.execute(db);
  return new Set(rows.map((row) => row.person_id));
}

// Tied people share the middle rank of their tie, so a large tie, which says little, weighs little
// in the merge.
async function structuredLane(
  db: Kysely<PipelineDatabase>,
  criteria: Criterion[],
  people: number[] | null,
  settings: FunnelSettings,
): Promise<StructuredEntry[]> {
  const seat = criteria.filter((criterion) => criterion.kind === "structured");
  if (seat.length === 0) return [];
  const filters = [sql<boolean>`(${people}::integer[] is null or seat.person_id = any(${people}::integer[]))`];
  filters.push(...seat.filter(isHardFilter).map(rowMatches));
  const boosts = seat.filter((criterion) => !isHardFilter(criterion)).map((criterion) => boost(criterion, settings));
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

function boost(criterion: Criterion, settings: FunnelSettings): RawBuilder<number> {
  const weight = criterion.mustHave ? settings.boost.mustHave : settings.boost.niceToHave;
  const column = COMPANY_COLUMNS[criterion.field];
  // A company detail the record lacks may match, so it adds a share of the weight.
  const unknown = column ? sql`when ${column} is null then ${weight * settings.boost.unknownShare}::float8` : sql``;
  return sql<number>`(case when ${rowMatches(criterion)} then ${weight}::float8 ${unknown} else 0::float8 end)`;
}

const COMPANY_COLUMNS: Partial<Record<CriterionField, RawBuilder<string | null>>> = {
  industry: sql`company.industry`,
  funding_stage: sql`company.stage`,
  ownership: sql`company.ownership`,
  revenue: sql`company.revenue`,
  headcount: sql`company.headcount`,
  headquarters: sql`company.hq`,
};

function rowMatches({ field, value }: Criterion): RawBuilder<boolean> {
  if (field === "years") return sql<boolean>`(${sql.join(value.map(heldIn), sql` or `)})`;
  if (field === "function") return sql<boolean>`${TITLE_FUNCTION} = any(${value}::text[])`;
  if (field === "level") {
    const headOf = value.includes("VP") || value.includes("SVP");
    return sql<boolean>`${TITLE_LEVEL} = any(${headOf ? [...value, HEAD_OF] : value}::text[])`;
  }
  const column = COMPANY_COLUMNS[field];
  if (!column) throw new Error(`${field} is not a field of a seat`);
  // A city is the model's free text, so it is compared without case.
  if (field === "headquarters") return sql<boolean>`lower(${column}) = any(${value.map((city) => city.toLowerCase())}::text[])`;
  return sql<boolean>`${column} = any(${value}::text[])`;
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
