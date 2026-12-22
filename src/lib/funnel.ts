import { startActiveObservation } from "@langfuse/tracing";
import { sql, type Kysely, type RawBuilder } from "kysely";
import { z } from "zod";
import type { PipelineDatabase } from "./db";
import { FIRM_YEAR } from "./facts";
import type { Criterion, CriterionField, QueryParser } from "./funnel-criteria";
import { vector, type RankedPerson } from "./hybrid";
import type { ProviderCall } from "./spend";
import type { Voyage } from "./voyage";

// Everything about the funnel that can be tuned, in one place. A benchmark run saves it with its
// settings. Tune on the dev briefs only.
export const FunnelSettings = z.object({
  // How many people each lane hands to the merge, and how many merged people form the pool.
  structuredDepth: z.number(),
  notesDepth: z.number(),
  poolSize: z.number(),
  // The constant in reciprocal rank fusion: each lane adds weight / (mergeK + rank), the notes lane
  // with a weight of 1 and the structured lane with structuredWeight. Runs saved before the weight
  // weighed the lanes equally.
  mergeK: z.number(),
  structuredWeight: z.number().default(1),
  // What a soft criterion adds to a work-history row's score in the structured lane when it
  // matches: mustHave or niceToHave. A company detail the record lacks adds unknownShare of that,
  // since it may match.
  boost: z.object({ mustHave: z.number(), niceToHave: z.number(), unknownShare: z.number() }),
});
export type FunnelSettings = z.infer<typeof FunnelSettings>;

export const FUNNEL_SETTINGS: FunnelSettings = {
  structuredDepth: 1000,
  notesDepth: 1000,
  poolSize: 1000,
  mergeK: 60,
  structuredWeight: 2,
  boost: { mustHave: 1, niceToHave: 0.5, unknownShare: 0.5 },
};

export type FunnelRequest = { query: string; people: number[] | null };
export type FunnelDeps = { voyage: Voyage; parse: QueryParser; clock: () => number };
export type FunnelResult = {
  // The pool, best first, each with their merge score.
  people: RankedPerson[];
  criteria: Criterion[];
  // The people each lane found, in the lane's order.
  lanes: { structured: number[]; notes: number[] };
  // What the search would take with no excluded waits: the slower of the two branches, then the merge.
  latencyMs: number;
  calls: ProviderCall[];
};

// The funnel: parse the query into criteria for a structured lane while a notes lane searches the
// whole query, then merge the two lanes into one pool. There is no reranker: on the dev briefs the
// merged order put as many right people in the top 10 and 30 as the reranker's (docs/tuning.md), and
// the full funnel's check reads every record it orders anyway.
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
      const found = await startActiveObservation(
        "structured-lane",
        async (lane) => {
          lane.update({ input: criteria });
          const entries = await structuredLane(db, criteria, people, settings);
          lane.update({ output: { count: entries.length, personIds: entries.slice(0, 10).map((entry) => entry.personId) } });
          return entries;
        },
        { asType: "retriever" },
      );
      return { criteria, found };
    }),
    // The notes lane is Vector over every chunk for the whole query, with no filter, so it finds
    // people whose work history is stale or incomplete. Keyword is left out: on the dev briefs it
    // added people who share the query's words but not its meaning (docs/tuning.md).
    timed(deps.clock, (calls) =>
      startActiveObservation(
        "notes-lane",
        async (lane) => {
          lane.update({ input: query });
          const { embeddings, call } = await deps.voyage.embed([query], "query");
          calls.push(call);
          const rows = await vector(db, { embedding: JSON.stringify(embeddings[0]), people, limit: settings.notesDepth });
          const found = rows.map((row) => row.person_id);
          lane.update({ output: { count: found.length, personIds: found.slice(0, 10) } });
          return found;
        },
        { asType: "retriever" },
      ),
    ),
  ]);
  // Failing only once both branches have settled leaves no paid call running, unrecorded, after the search ends.
  if (structuredBranch.status === "rejected") throw structuredBranch.reason;
  if (notesBranch.status === "rejected") throw notesBranch.reason;
  const structured = structuredBranch.value;
  const notes = notesBranch.value;

  const merged = await timed(deps.clock, () =>
    startActiveObservation("merge", async (merge) => {
      merge.update({ input: { structured: structured.value.found.length, notes: notes.value.length } });
      // 3. Merge the lanes into one pool. A must-have about the firm's own past searches can be met
      // only by someone the firm has a past-search entry for, and those entries are the firm's own
      // complete records, so everyone else leaves the pool. The parser writes a search for people
      // with no such entry ("never contacted by us") as other, so it keeps everyone.
      let pool = mergeLanes(structured.value.found, notes.value, settings);
      if (pool.length > 0 && structured.value.criteria.some((criterion) => criterion.field === "past_search" && criterion.mustHave)) {
        const searched = await db
          .selectFrom("visible.chunk")
          .select("person_id")
          .distinct()
          .where("kind", "=", "past_search")
          .where("person_id", "in", pool.map((person) => person.personId))
          .execute();
        const inPastSearches = new Set(searched.map((row) => row.person_id));
        pool = pool.filter((person) => inPastSearches.has(person.personId));
      }
      merge.update({ output: { pool: pool.length } });
      return pool;
    }),
  );

  return {
    people: merged.value,
    criteria: structured.value.criteria,
    lanes: { structured: structured.value.found.map((entry) => entry.personId), notes: notes.value },
    latencyMs: Math.max(structured.latencyMs, notes.latencyMs) + merged.latencyMs,
    calls: [...structured.calls, ...notes.calls],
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
    with seat as (
      select person_id, title, company_id, start_year, end_year from visible.work_history
      union all
      ${noteSeats(seat)}
    ),
    scored as (
      select seat.person_id, max(${score})::float8 as score
      from seat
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

// Seats a note gives: a note that names a company the person's work history does not have, such as
// "New job: VP Engineering at Wren Freight", is read as a seat at that company, with the note's text
// as its title. Notes give the newest job a stale profile lacks, so the seat counts as the current
// one. The only other notes that name such a company tell of one of the firm's past searches, run
// for that company as its client: a company a past-search line of the person names, in a search
// they were not placed in, is never their seat. (A job they left, or a past employer, is in their
// work history.) Only companies whose record meets, or lacks, every must-have company criterion are
// looked for, so a search with no such criterion has no note seats: a name says nothing else about the job.
function noteSeats(seat: Criterion[]): RawBuilder<unknown> {
  const companyMustHaves = seat.filter((criterion) => criterion.mustHave && COMPANY_COLUMNS[criterion.field]);
  const none = sql`select null::integer, null::text, null::integer, null::integer, null::integer where false`;
  if (companyMustHaves.length === 0) return none;
  const meets = companyMustHaves.map((criterion) => sql<boolean>`(${COMPANY_COLUMNS[criterion.field]} is null or ${rowMatches(criterion)})`);
  // chunk_note_words, a text index over notes alone, finds the notes holding every word of the name;
  // the pattern keeps those that name it as whole words. A company name is a word of its own and a
  // suffix, letters only (companyNames), so it is its own pattern, and no company's name lies inside
  // another's.
  return sql`
    select note.person_id, note.body, company.id, ${FIRM_YEAR}::int, null::int
    from visible.company as company
    join visible.chunk as note on note.kind = 'note' and to_tsvector('english', note.body) @@ plainto_tsquery('english', company.name)
      and note.body ~ ('\\m' || company.name || '\\M')
    where ${sql.join(meets, sql` and `)}
      and not exists (select from visible.work_history as held where held.person_id = note.person_id and held.company_id = company.id)
      and not exists (
        select from visible.chunk as line
        where line.person_id = note.person_id and line.kind = 'past_search'
          and position(company.name in line.body) > 0 and position('not placed' in line.body) > 0
      )`;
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

// Reciprocal rank fusion of the two lanes: each adds weight / (mergeK + rank) for the people it
// found, so someone both lanes found ranks above someone only one found at the same place. The
// structured lane weighs more: it matched the seat on the CRM's own fields, where the notes lane
// found only text of a similar meaning. Returns the pool, best first.
export function mergeLanes(structured: StructuredEntry[], notes: number[], settings: FunnelSettings): RankedPerson[] {
  const scores = new Map<number, number>();
  const add = (personId: number, weight: number, rank: number) => {
    scores.set(personId, (scores.get(personId) ?? 0) + weight / (settings.mergeK + rank));
  };
  for (const entry of structured) add(entry.personId, settings.structuredWeight, entry.rank);
  notes.forEach((personId, index) => add(personId, 1, index + 1));
  return [...scores]
    .map(([personId, score]) => ({ personId, score }))
    .sort((a, b) => b.score - a.score || a.personId - b.personId)
    .slice(0, settings.poolSize);
}
