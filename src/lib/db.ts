import { Kysely, PostgresDialect, sql, type ColumnType, type Generated } from "kysely";
import { Migrator, type Migration } from "kysely/migration";
import { Pool, type PoolConfig } from "pg";
import { readDatabaseUrl } from "./env";
import { wait } from "./http";

// Hidden facts: the truth about the firm. Only the generator, the answer-key builder and the
// scorer read these, through the owner login (DATABASE_URL).
interface HiddenTables {
  "hidden.firm": { seed: number; people: number };
  "hidden.company": {
    id: number;
    industry: string;
    stage: string | null;
    ownership: string;
    revenue: string;
    headcount: string;
    hq: string;
  };
  "hidden.search": { id: number; function: string; level: string; company_id: number; year: number };
  "hidden.person": {
    id: number;
    location: string;
    relocates_to: string[];
    availability: string;
    pay_from_k: number;
    next_function: string;
    next_level: string;
  };
  "hidden.candidacy": { person_id: number; search_id: number; stage: string; reason: string | null };
  "hidden.note_plan": {
    person_id: number;
    seq: number;
    written_on: ColumnType<Date, string, never>;
    kind: "note" | "call";
    recruiter: number;
    facts: string[];
  };
  "hidden.seat": {
    person_id: number;
    seq: number;
    function: string;
    level: string;
    company_id: number;
    start_year: number;
    end_year: number | null;
  };
  "hidden.answer_key": { brief_id: string; person_id: number };
}

// The visible record: what a CRM holds. Pipelines read only this.
interface VisibleTables {
  "visible.company": {
    id: number;
    name: string;
    industry: string;
    stage: string | null;
    ownership: string | null;
    revenue: string | null;
    headcount: string;
    hq: string;
  };
  "visible.person": { id: number; name: string; headline: string; location: string };
  "visible.work_history": {
    person_id: number;
    seq: number;
    company_id: number;
    title: string;
    start_year: number;
    end_year: number | null;
  };
  // note_seq is the note's number in the person's note plan, set only on note chunks.
  "visible.chunk": {
    id: Generated<number>;
    person_id: number;
    kind: "profile" | "note" | "past_search";
    note_seq: ColumnType<number | null, number | null | undefined, number | null>;
    body: string;
  };
  // body_hash is the SHA-256 of a chunk's text as UTF-8; embedding is pgvector's text form.
  "visible.chunk_embedding": { body_hash: Buffer; embedding: string };
  // Kept in step with visible.chunk by triggers (migration 0008); words is the text vector.
  "visible.chunk_search": { chunk_id: number; person_id: number; body_hash: Buffer; words: string };
}

interface BenchTables {
  "bench.run": {
    id: Generated<number>;
    started_at: Generated<Date>;
    finished_at: Date | null;
    status: Generated<"running" | "finished" | "failed">;
    settings: ColumnType<unknown, string, string>;
    published: Generated<boolean>;
    // 1 to 4 findings the Results page shows with the run, each { title, body }.
    findings: ColumnType<unknown, string | null | undefined, string | null>;
  };
  "bench.result": {
    run_id: number;
    brief_id: string;
    pipeline: string;
    answer_key_size: number;
    found_in_top_100: number;
    recall_at_100: number;
    precision_at_10: number;
    precision_at_30: number;
    latency_ms: number;
    cost_usd: number;
    ranked_person_ids: number[];
    usage: ColumnType<unknown, string, never>;
    // A funnel search's SearchDetail and the scorer's CriteriaTruth (src/lib/search-detail.ts).
    detail: ColumnType<unknown, string | null | undefined, never>;
    criteria_truth: ColumnType<unknown, string | null | undefined, never>;
    // Recall in the top 100 by how many people the check reviewed, and both reviews' scores, on the
    // Haiku full funnel's rows (src/lib/bench-complete.ts).
    recall_by_depth: ColumnType<unknown, string | null | undefined, string | null>;
    // Precision in the top R, R the answer key's size; null when the key holds more than the 100 stored.
    r_precision: ColumnType<number | null, number | null | undefined, never>;
  };
  // One stored example search for the Search page, in the shape of StoredExample (src/lib/examples.ts).
  "bench.example": { brief_id: string; position: number; example: ColumnType<unknown, string, never> };
  // One person a search missed, or a full funnel's check wrongly failed, with the reason and the
  // evidence (src/lib/misses.ts).
  "bench.miss": {
    run_id: number;
    brief_id: string;
    pipeline: string;
    person_id: number;
    reason: string;
    detail: string;
    name: string;
    headline: string;
    evidence: ColumnType<unknown, string, never>;
  };
  // One judge's result in the judge check, in the shape of StoredJudge (src/lib/judge-score.ts).
  "bench.judge_check": { judge: string; result: ColumnType<unknown, string, never> };
}

// Live search's access keys and its log of searches. Only the owner reads these tables; the live
// search login reaches them through functions (migration 0012_live_search).
interface LiveTables {
  // key_hash is the SHA-256 of the key; the key itself is never stored.
  "live.access_key": {
    id: Generated<number>;
    label: string;
    key_hash: Buffer;
    active: Generated<boolean>;
    daily_limit: number;
    created_at: Generated<Date>;
    first_opened_at: Date | null;
    last_opened_at: Date | null;
  };
  // outcome is null while the search runs, and stays null if the function running it was killed.
  "live.search": {
    id: Generated<number>;
    key_id: number;
    query: string;
    started_at: Generated<Date>;
    left_at: Date | null;
    finished_at: Date | null;
    outcome: LiveSearchOutcome | null;
    counted: ColumnType<boolean, never, never>;
    latency_ms: number | null;
    waited_ms: number | null;
    cost_usd: number | null;
    // For a page of more people (Show more): the search it continues, and how far down that
    // search's ranking will have been checked once the page is done. Both null for a search.
    continues: number | null;
    checked_to: number | null;
  };
  // A finished search's ranking, kept so Show more can check further down it (migration 0020).
  "live.ranking": { search_id: number; criteria: ColumnType<unknown, string, never>; person_ids: number[]; first_checked: number; checked: number };
  // How often a key was refused for a limit on one UTC day; reason is a key of REFUSALS
  // (src/lib/live-search.ts).
  "live.refusal": { key_id: number; day: ColumnType<Date, never, never>; reason: string; count: number; last_at: Date };
}

// How a search that started ended. done: it ran to the end. left: the visitor left before it did.
// unreadable: its query could not be read into criteria. failed: a provider or the database
// failed. budget: live search's spending limit stopped it. timed_out: it ran out of time.
const LIVE_SEARCH_OUTCOMES = ["done", "left", "unreadable", "failed", "budget", "timed_out"] as const;
export type LiveSearchOutcome = (typeof LIVE_SEARCH_OUTCOMES)[number];

// What each login can see. The database enforces it: see migrations 0003_firm and 0012_live_search.
export type PipelineDatabase = VisibleTables;
export type SiteDatabase = BenchTables;
// The live search login can read no table at all, only call live search's functions.
export type LiveDatabase = Record<never, never>;

export interface Database extends HiddenTables, VisibleTables, BenchTables, LiveTables {
  spend: {
    id: Generated<number>;
    provider: string;
    job: string;
    model: string;
    reserved_usd: number;
    cost_usd: number | null;
    created_at: Generated<Date>;
    settled_at: Date | null;
  };
}

// Encrypts without verifying the server certificate, the same as libpq's sslmode=require. A
// connection string that sets sslmode itself, as Neon's do, overrides this.
export function connectDatabase<DB = Database>(
  databaseUrl: string,
  options: Pick<PoolConfig, "max" | "idleTimeoutMillis" | "connectionTimeoutMillis" | "keepAlive" | "statement_timeout"> = {},
): Kysely<DB> {
  const pool = new Pool({ connectionString: databaseUrl, ssl: { rejectUnauthorized: false }, ...options });
  // A connection that drops emits an error, on the pool while it is idle and on the connection
  // itself while a query holds it, which unheard would end the process. The query in flight fails
  // with the error, and the pool replaces the connection.
  pool.on("connect", (client) => client.on("error", (error) => console.error(`A database connection dropped and will be replaced: ${error.message}`)));
  // The pool passes on an idle connection's error, which the listener above has already reported.
  pool.on("error", () => {});
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}

// What pg reports when a connection drops, times out or is refused, and the server's codes for a
// connection it closed or a statement it cancelled. A step that failed this way can be tried again.
const LOST_MESSAGE = /Connection terminated|timeout exceeded when trying to connect|Query read timeout|not queryable/;
const LOST_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "57P01", "57P02", "57P03", "53300", "57014"]);
function isLostConnection(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error ? String(error.code) : "";
  return LOST_MESSAGE.test(error.message) || LOST_CODES.has(code) || code.startsWith("08");
}

// About two minutes in all: a dropped connection is replaced at once, and a database restart is over in less.
const RETRY_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 30_000, 30_000];

// Runs a step that is safe to run twice, trying it again while the connection to the database is
// lost. Any other error, or a connection still lost after the last wait, is thrown.
export async function retryOnLostConnection<T>(step: () => Promise<T>, sleep: (ms: number) => Promise<void> = wait): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await step();
    } catch (error) {
      const waitMs = RETRY_WAITS_MS[tries];
      if (waitMs === undefined || !isLostConnection(error)) throw error;
      await sleep(waitMs);
    }
  }
}

let site: Kysely<SiteDatabase> | undefined;

// The site's own login, which can read stored runs and nothing else. On Vercel SITE_DATABASE_URL
// points at Neon's pooled host (PgBouncer in transaction mode), so each instance keeps a few
// short-lived connections and relies on no session state.
export function siteDatabase(): Kysely<SiteDatabase> {
  if (!site) {
    const url = readDatabaseUrl("SITE_DATABASE_URL", process.env);
    if (!url.ok) throw new Error(url.problem);
    site = connectDatabase<SiteDatabase>(url.value, { max: 3, idleTimeoutMillis: 5_000 });
  }
  return site;
}

let livePipeline: Kysely<PipelineDatabase> | undefined;
let live: Kysely<LiveDatabase> | undefined;

// The two logins a live search uses on the site, also through the pooled host: the
// pipeline's, to search the visible record, and live search's own, to check keys, log searches and
// use the spend ledger's functions.
export function livePipelineDatabase(): Kysely<PipelineDatabase> {
  if (!livePipeline) {
    const url = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
    if (!url.ok) throw new Error(url.problem);
    livePipeline = connectDatabase<PipelineDatabase>(url.value, { max: 3, idleTimeoutMillis: 5_000 });
  }
  return livePipeline;
}

export function liveDatabase(): Kysely<LiveDatabase> {
  if (!live) {
    const url = readDatabaseUrl("LIVE_DATABASE_URL", process.env);
    if (!url.ok) throw new Error(url.problem);
    live = connectDatabase<LiveDatabase>(url.value, { max: 3, idleTimeoutMillis: 5_000 });
  }
  return live;
}

export const migrations: Record<string, Migration> = {
  "0001_spend": {
    async up(db) {
      // Each row is one paid call. Until the call returns, cost_usd is null and the row counts
      // at reserved_usd, the most the call can cost.
      await sql`
        create table spend (
          id integer generated always as identity primary key,
          provider text not null,
          job text not null,
          model text not null,
          reserved_usd double precision not null,
          cost_usd double precision,
          created_at timestamptz not null default now(),
          settled_at timestamptz
        )`.execute(db);
      // A transaction-scoped advisory lock serialises reservations from every process, so two
      // jobs can never both pass the budget check with the same headroom. Doing it in one
      // function keeps the lock to a single round trip.
      await sql`
        create function reserve_spend(
          p_provider text,
          p_job text,
          p_model text,
          p_max_cost_usd double precision,
          p_provider_cap_usd double precision,
          p_job_budget_usd double precision
        ) returns table (reservation_id integer, provider_spent_usd double precision, job_spent_usd double precision)
        language plpgsql as $$
        declare
          v_provider_spent double precision;
          v_job_spent double precision;
          v_id integer;
        begin
          perform pg_advisory_xact_lock(hashtext('reserve_spend'));
          select coalesce(sum(coalesce(s.cost_usd, s.reserved_usd)), 0) into v_provider_spent
            from spend s where s.provider = p_provider;
          select coalesce(sum(coalesce(s.cost_usd, s.reserved_usd)), 0) into v_job_spent
            from spend s where s.job = p_job;
          if (p_provider_cap_usd is null or v_provider_spent + p_max_cost_usd <= p_provider_cap_usd)
             and v_job_spent + p_max_cost_usd <= p_job_budget_usd then
            insert into spend (provider, job, model, reserved_usd)
              values (p_provider, p_job, p_model, p_max_cost_usd)
              returning spend.id into v_id;
          end if;
          return query select v_id, v_provider_spent, v_job_spent;
        end
        $$`.execute(db);
    },
  },
  // Supabase serves the public schema through its Data API, and by default grants the API's anon
  // and authenticated roles full access to every table, sequence and function created there.
  // Nothing here is meant to be reachable that way. The roles exist only on Supabase.
  "0002_close_data_api": {
    async up(db) {
      await sql`alter default privileges revoke execute on functions from public`.execute(db);
      await sql`
        revoke execute on function reserve_spend(text, text, text, double precision, double precision, double precision)
        from public`.execute(db);
      await sql`
        do $$
        begin
          if exists (select from pg_roles where rolname = 'anon') then
            revoke all on all tables in schema public from anon, authenticated;
            revoke all on all sequences in schema public from anon, authenticated;
            revoke all on function reserve_spend(text, text, text, double precision, double precision, double precision)
              from anon, authenticated;
            alter default privileges in schema public revoke all on tables from anon, authenticated;
            alter default privileges in schema public revoke all on sequences from anon, authenticated;
            alter default privileges in schema public revoke all on functions from anon, authenticated;
          end if;
        end
        $$`.execute(db);
    },
  },
  // Hidden facts and the visible record live in separate schemas. Pipelines log in as
  // bench_pipeline, which can read the visible record and nothing else; the site logs in as
  // bench_site, which can read stored runs and nothing else. Neither can read hidden facts, so a
  // pipeline that tried would get a permission error, not an answer.
  "0003_firm": {
    async up(db) {
      await sql`
        do $$
        begin
          if not exists (select from pg_roles where rolname = 'bench_pipeline') then
            create role bench_pipeline nologin;
          end if;
          if not exists (select from pg_roles where rolname = 'bench_site') then
            create role bench_site nologin;
          end if;
        end
        $$`.execute(db);

      await sql`create schema hidden`.execute(db);
      await sql`create table hidden.firm (seed integer not null, people integer not null)`.execute(db);
      await sql`create table hidden.company (id integer primary key, industry text not null, stage text not null)`.execute(db);
      await sql`
        create table hidden.seat (
          person_id integer not null,
          seq smallint not null,
          function text not null,
          level text not null,
          company_id integer not null references hidden.company,
          start_year smallint not null,
          end_year smallint,
          primary key (person_id, seq)
        )`.execute(db);
      await sql`
        create table hidden.answer_key (brief_id text not null, person_id integer not null, primary key (brief_id, person_id))
      `.execute(db);

      await sql`create schema visible`.execute(db);
      await sql`create table visible.company (id integer primary key, name text not null, industry text not null, stage text)`.execute(
        db,
      );
      await sql`create table visible.person (id integer primary key, name text not null, headline text not null)`.execute(db);
      await sql`
        create table visible.work_history (
          person_id integer not null references visible.person,
          seq smallint not null,
          company_id integer not null references visible.company,
          title text not null,
          start_year smallint not null,
          end_year smallint,
          primary key (person_id, seq)
        )`.execute(db);
      await sql`
        create table visible.chunk (
          id integer generated always as identity primary key,
          person_id integer not null references visible.person,
          kind text not null check (kind in ('profile', 'note', 'past_search')),
          body text not null
        )`.execute(db);
      await sql`create index chunk_person on visible.chunk (person_id)`.execute(db);
      // An expression index, so the text is stored once, not again as a tsvector column.
      await sql`create index chunk_text on visible.chunk using gin (to_tsvector('english', body))`.execute(db);
      await sql`grant usage on schema visible to bench_pipeline`.execute(db);
      await sql`grant select on all tables in schema visible to bench_pipeline`.execute(db);
      await sql`alter default privileges in schema visible grant select on tables to bench_pipeline`.execute(db);
      await sql`alter default privileges in schema visible grant execute on functions to bench_pipeline`.execute(db);

      await sql`create schema bench`.execute(db);
      await sql`
        create table bench.run (
          id integer generated always as identity primary key,
          started_at timestamptz not null default now(),
          finished_at timestamptz,
          status text not null default 'running' check (status in ('running', 'finished', 'failed')),
          settings jsonb not null,
          published boolean not null default false,
          check (not published or status = 'finished')
        )`.execute(db);
      // At most one published run: every published row has the same index key.
      await sql`create unique index run_one_published on bench.run ((true)) where published`.execute(db);
      await sql`
        create table bench.result (
          run_id integer not null references bench.run,
          brief_id text not null,
          pipeline text not null,
          answer_key_size integer not null,
          recall_at_100 double precision not null,
          precision_at_10 double precision not null,
          precision_at_30 double precision not null,
          latency_ms double precision not null,
          cost_usd double precision not null,
          ranked_person_ids integer[] not null,
          primary key (run_id, brief_id, pipeline)
        )`.execute(db);
      await sql`grant usage on schema bench to bench_site`.execute(db);
      await sql`grant select on bench.run, bench.result to bench_site`.execute(db);
    },
  },
  // 0003 let pipelines execute every future function in the visible schema, so a security
  // definer function added there could hand them hidden facts. Each one must be granted on purpose.
  "0004_no_default_pipeline_execute": {
    async up(db) {
      await sql`alter default privileges in schema visible revoke execute on functions from bench_pipeline`.execute(db);
    },
  },
  // The full firm: every company attribute, past searches and candidacies, the person facts only
  // notes carry, and the plan of which facts each note will carry. The new columns cannot be filled
  // for a firm that already exists, so this deletes the firm the generator wrote; pnpm generate
  // writes it again. Nothing else is touched.
  "0005_full_firm": {
    async up(db) {
      for (const table of [
        "hidden.answer_key",
        "hidden.seat",
        "hidden.company",
        "hidden.firm",
        "visible.chunk",
        "visible.work_history",
        "visible.person",
        "visible.company",
      ]) {
        await sql`delete from ${sql.table(table)}`.execute(db);
      }
      await sql`
        alter table hidden.company
          alter column stage drop not null,
          add column ownership text not null,
          add column revenue text not null,
          add column headcount text not null,
          add column hq text not null`.execute(db);
      await sql`
        create table hidden.search (
          id smallint primary key,
          function text not null,
          level text not null,
          company_id integer not null references hidden.company,
          year smallint not null
        )`.execute(db);
      await sql`
        create table hidden.person (
          id integer primary key,
          location text not null,
          relocates_to text[] not null,
          availability text not null,
          pay_from_k smallint not null,
          next_function text not null,
          next_level text not null
        )`.execute(db);
      await sql`alter table hidden.seat add foreign key (person_id) references hidden.person`.execute(db);
      await sql`
        create table hidden.candidacy (
          person_id integer not null references hidden.person,
          search_id smallint not null references hidden.search,
          stage text not null,
          reason text,
          primary key (person_id, search_id),
          check ((stage = 'placed') = (reason is null))
        )`.execute(db);
      await sql`
        create table hidden.note_plan (
          person_id integer not null references hidden.person,
          seq smallint not null,
          written_on date not null,
          kind text not null check (kind in ('note', 'call')),
          recruiter smallint not null,
          facts text[] not null,
          primary key (person_id, seq)
        )`.execute(db);
      await sql`
        alter table visible.company
          add column ownership text,
          add column revenue text,
          add column headcount text not null,
          add column hq text not null`.execute(db);
      await sql`alter table visible.person add column location text not null`.execute(db);
    },
  },
  // Notes are paid for, so each note chunk records which planned note it is. That lets a rewrite
  // replace exactly one person's notes, and the evidence display find the facts a note carries.
  "0006_note_chunks": {
    async up(db) {
      await sql`
        alter table visible.chunk
          add column note_seq smallint,
          add check ((kind = 'note') = (note_seq is not null))`.execute(db);
      await sql`create unique index chunk_note on visible.chunk (person_id, note_seq) where kind = 'note'`.execute(db);
    },
  },
  // Embeddings live beside the chunks, keyed by the SHA-256 of the text rather than the chunk id:
  // the notes job stores note chunks again under new ids, and a paid embedding must still find its
  // text. Search runs as functions granted to the pipeline login by name, with the caller's rights.
  // docs/providers.md says why vectors have 512 dimensions.
  "0007_vector_search": {
    async up(db) {
      await sql`set local lock_timeout = '5s'`.execute(db);
      await sql`create schema if not exists extensions`.execute(db);
      await sql`create extension if not exists vector with schema extensions`.execute(db);
      // The pipeline login needs pgvector's types and operators. Supabase grants this schema to its
      // public API roles already, so this gives bench_pipeline nothing they lack.
      await sql`grant usage on schema extensions to bench_pipeline`.execute(db);
      // 0002 revoked execute from everyone on functions this login creates, pgvector's included.
      await sql`grant execute on function extensions.cosine_distance(extensions.halfvec, extensions.halfvec) to bench_pipeline`.execute(db);
      await sql`
        create table visible.chunk_embedding (
          body_hash bytea primary key,
          embedding extensions.halfvec(512) not null
        )`.execute(db);
      await sql`grant select on visible.chunk_embedding to bench_pipeline`.execute(db);

      // Keyword, the legacy baseline: Postgres full-text search over chunks, rolled up to people. A
      // recruiter's sentence is turned into its stemmed words joined with OR, because requiring every
      // word would match almost nobody; ts_rank then puts people who match more of the words, more
      // often, first. A person scores their best chunk, plus 10% for each other chunk that matches.
      // people limits the search to those people; null searches everyone.
      await sql`
        create function visible.keyword_people(query text, people integer[], max_people integer)
        returns table (person_id integer, score double precision)
        language sql stable as $$
          with terms as (
            select (
              select string_agg(format('%L', lexeme), ' | ')
              from unnest(tsvector_to_array(to_tsvector('english', query))) as lexeme
            )::tsquery as terms
          )
          select chunk.person_id,
            max(ts_rank(to_tsvector('english', chunk.body), terms.terms))::float8 * (1 + 0.1 * (count(*) - 1))::float8 as score
          from visible.chunk as chunk, terms
          where to_tsvector('english', chunk.body) @@ terms.terms
            and (people is null or chunk.person_id = any(people))
          group by chunk.person_id
          order by score desc, chunk.person_id
          limit max_people
        $$`.execute(db);

      // Cosine similarity of each chunk to the query, rolled up the way Keyword does: the best chunk,
      // plus 10% for each other chunk that matches, where a chunk matches when it is at least
      // match_similarity similar. Every person with an embedded chunk is ranked.
      await sql`
        create function visible.vector_people(
          query_embedding extensions.halfvec(512), match_similarity double precision, people integer[], max_people integer
        )
        returns table (person_id integer, score double precision)
        language sql stable as $$
          with scored as (
            select chunk.person_id,
              1 - (embedding.embedding operator(extensions.<=>) query_embedding) as similarity
            from visible.chunk as chunk
            join visible.chunk_embedding as embedding on embedding.body_hash = sha256(convert_to(chunk.body, 'UTF8'))
            where people is null or chunk.person_id = any(people)
          )
          select scored.person_id,
            max(similarity)::float8 * (1 + 0.1 * greatest(count(*) filter (where similarity >= match_similarity) - 1, 0))::float8 as score
          from scored
          group by scored.person_id
          order by score desc, scored.person_id
          limit max_people
        $$`.execute(db);

      // Reciprocal rank fusion of the two rankings of people: each lane's top lane_depth people,
      // each scoring 1 / (60 + rank) in each lane it ranks them, summed.
      await sql`
        create function visible.hybrid_people(
          query text, query_embedding extensions.halfvec(512), match_similarity double precision,
          people integer[], lane_depth integer, max_people integer
        )
        returns table (person_id integer, score double precision)
        language sql stable as $$
          with lanes as (
            select keyword.person_id, row_number() over (order by keyword.score desc, keyword.person_id) as rank
            from visible.keyword_people(query, people, lane_depth) as keyword
            union all
            select vector.person_id, row_number() over (order by vector.score desc, vector.person_id) as rank
            from visible.vector_people(query_embedding, match_similarity, people, lane_depth) as vector
          )
          select lanes.person_id, sum(1.0 / (60 + lanes.rank))::float8 as score
          from lanes
          group by lanes.person_id
          order by score desc, lanes.person_id
          limit max_people
        $$`.execute(db);
      await sql`grant execute on function visible.keyword_people(text, integer[], integer) to bench_pipeline`.execute(db);
      await sql`
        grant execute on function visible.vector_people(extensions.halfvec, double precision, integer[], integer) to bench_pipeline
      `.execute(db);
      await sql`
        grant execute on function visible.hybrid_people(text, extensions.halfvec, double precision, integer[], integer, integer)
        to bench_pipeline`.execute(db);

      // Each paid call a search made: provider, model, tokens, cost and time.
      await sql`alter table bench.result add column usage jsonb not null default '[]'`.execute(db);
    },
  },
  // Searches over the full firm took 1 to 28 seconds rebuilding text vectors and hashing texts, so
  // visible.chunk_search keeps both, worked out once when a chunk is stored. It is a table of its own,
  // filled by triggers, as adding columns would rewrite visible.chunk under a lock that stops all
  // reads. Results are unchanged; docs/providers.md has the timings.
  "0008_chunk_search": {
    async up(db) {
      await sql`set local lock_timeout = '5s'`.execute(db);
      await sql`
        create table visible.chunk_search (
          chunk_id integer primary key references visible.chunk on delete cascade,
          person_id integer not null,
          body_hash bytea not null,
          words tsvector not null
        )`.execute(db);
      await sql`grant select on visible.chunk_search to bench_pipeline`.execute(db);

      // Chunks are only ever inserted and deleted, but an update is kept in step too.
      await sql`
        create function visible.fill_chunk_search() returns trigger
        language plpgsql as $$
        begin
          insert into visible.chunk_search (chunk_id, person_id, body_hash, words)
          select stored.id, stored.person_id, sha256(convert_to(stored.body, 'UTF8')), to_tsvector('english', stored.body)
          from stored
          on conflict (chunk_id) do update
            set person_id = excluded.person_id, body_hash = excluded.body_hash, words = excluded.words;
          return null;
        end
        $$`.execute(db);
      await sql`
        create trigger chunk_search_on_insert after insert on visible.chunk
        referencing new table as stored
        for each statement execute function visible.fill_chunk_search()`.execute(db);
      await sql`
        create trigger chunk_search_on_update after update on visible.chunk
        referencing new table as stored
        for each statement execute function visible.fill_chunk_search()`.execute(db);

      // Creating the triggers locked visible.chunk against writes, though not reads, until this
      // migration commits, so no chunk can be stored between this fill and them.
      await sql`
        insert into visible.chunk_search (chunk_id, person_id, body_hash, words)
        select id, person_id, sha256(convert_to(body, 'UTF8')), to_tsvector('english', body)
        from visible.chunk`.execute(db);
      await sql`create index chunk_search_words on visible.chunk_search using gin (words)`.execute(db);
      // Vector reads only the hash and the person, from this index alone.
      await sql`create index chunk_search_hash on visible.chunk_search (body_hash) include (person_id)`.execute(db);
      await sql`analyze visible.chunk_search`.execute(db);

      // Each search scores the chunks in a materialized step first, so what is grouped by person
      // is a person and a number, not a whole text vector or embedding, and fits in the small
      // work_mem of the free plan instead of spilling to disk.
      await sql`
        create or replace function visible.keyword_people(query text, people integer[], max_people integer)
        returns table (person_id integer, score double precision)
        language sql stable as $$
          with terms as (
            select (
              select string_agg(format('%L', lexeme), ' | ')
              from unnest(tsvector_to_array(to_tsvector('english', query))) as lexeme
            )::tsquery as terms
          ),
          ranked as materialized (
            select chunk.person_id, ts_rank(chunk.words, terms.terms) as rank
            from visible.chunk_search as chunk, terms
            where chunk.words @@ terms.terms
              and (people is null or chunk.person_id = any(people))
          )
          select ranked.person_id,
            max(ranked.rank)::float8 * (1 + 0.1 * (count(*) - 1))::float8 as score
          from ranked
          group by ranked.person_id
          order by score desc, ranked.person_id
          limit max_people
        $$`.execute(db);

      // Every embedding is scored in one sequential read, then matched to its chunks by hash.
      await sql`
        create or replace function visible.vector_people(
          query_embedding extensions.halfvec(512), match_similarity double precision, people integer[], max_people integer
        )
        returns table (person_id integer, score double precision)
        language sql stable as $$
          with similarity as materialized (
            select embedding.body_hash,
              1 - (embedding.embedding operator(extensions.<=>) query_embedding) as similarity
            from visible.chunk_embedding as embedding
          ),
          scored as (
            select chunk.person_id, similarity.similarity
            from visible.chunk_search as chunk
            join similarity on similarity.body_hash = chunk.body_hash
            where people is null or chunk.person_id = any(people)
          )
          select scored.person_id,
            max(scored.similarity)::float8
              * (1 + 0.1 * greatest(count(*) filter (where scored.similarity >= match_similarity) - 1, 0))::float8 as score
          from scored
          group by scored.person_id
          order by score desc, scored.person_id
          limit max_people
        $$`.execute(db);

      // Last, as it locks visible.chunk against reads too until the commit.
      await sql`drop index visible.chunk_text`.execute(db);
    },
  },
  // What a funnel search found beside its ranking: its criteria, the people each lane found and
  // each checked person's result per criterion with its quote (SearchDetail), and, from the scorer,
  // whether each of those criteria is true by hidden facts (CriteriaTruth). Null for other pipelines.
  "0009_search_detail": {
    async up(db) {
      await sql`alter table bench.result add column detail jsonb, add column criteria_truth jsonb`.execute(db);
    },
  },
  // The Search page's example searches. The site's login reads only the bench schema, so each
  // example holds everything the page shows, the people's visible records included. It never holds
  // hidden facts: the examples command reads records through the pipeline login.
  "0010_example": {
    async up(db) {
      await sql`
        create table bench.example (
          brief_id text primary key,
          position smallint not null,
          example jsonb not null
        )`.execute(db);
      await sql`grant select on bench.example to bench_site`.execute(db);
    },
  },
  // Who each search missed and why, worked out by the scorer from hidden facts and saved here, so
  // the site can show it without reading hidden facts. One row per person: someone outside the top
  // 100, or someone a full funnel's check wrongly failed inside it. Each result also saves how many
  // of its answer key it found in its top 100; for results saved before, recall is that number over
  // the answer key's size, so rounding it back is exact.
  "0011_misses": {
    async up(db) {
      await sql`alter table bench.result add column found_in_top_100 integer`.execute(db);
      await sql`update bench.result set found_in_top_100 = round(recall_at_100 * answer_key_size)`.execute(db);
      await sql`alter table bench.result alter column found_in_top_100 set not null`.execute(db);
      await sql`
        create table bench.miss (
          run_id integer not null,
          brief_id text not null,
          pipeline text not null,
          person_id integer not null,
          reason text not null,
          detail text not null,
          name text not null,
          headline text not null,
          evidence jsonb not null,
          primary key (run_id, brief_id, pipeline, person_id),
          foreign key (run_id, brief_id, pipeline) references bench.result
        )`.execute(db);
      await sql`grant select on bench.miss to bench_site`.execute(db);
    },
  },
  // Live search: access keys, a log of searches, and a login, bench_live, for the website to use
  // them with. bench_live can read no table. It can only call the functions below, which run with
  // their owner's rights and do one narrow thing each, so even its password could not list keys,
  // read the log, choose live search's budgets or touch another job's spending. Searching itself
  // goes through bench_pipeline, as for every pipeline.
  "0012_live_search": {
    async up(db) {
      await sql`
        do $$
        begin
          if not exists (select from pg_roles where rolname = 'bench_live') then
            create role bench_live nologin;
          end if;
        end
        $$`.execute(db);
      await sql`create schema live`.execute(db);
      await sql`
        create table live.access_key (
          id integer generated always as identity primary key,
          label text not null unique,
          key_hash bytea not null unique,
          active boolean not null default true,
          daily_limit integer not null check (daily_limit > 0),
          created_at timestamptz not null default now(),
          first_opened_at timestamptz,
          last_opened_at timestamptz
        )`.execute(db);
      // left_at: when the server saw the visitor leave. The search then starts no new paid call and
      // no longer counts as running, though it ends, and is logged, only once calls in flight end.
      // counted: whether a search counts toward its key's searches for the day. One still running
      // does, and one that ended through the visitor; one that failed on the site's side does not.
      // latency_ms: the search's latency as the benchmark measures it and the page shows it, which
      // leaves out time spent waiting on a provider's rate limit; only a search that ran to the end
      // has one. waited_ms: how long the visitor waited, from the search's start until it ended or
      // they left.
      await sql`
        create table live.search (
          id integer generated always as identity primary key,
          key_id integer not null references live.access_key,
          query text not null,
          started_at timestamptz not null default now(),
          left_at timestamptz,
          finished_at timestamptz,
          outcome text check (outcome in (${sql.join(LIVE_SEARCH_OUTCOMES.map((outcome) => sql.lit(outcome)))})),
          counted boolean generated always as (outcome is null or outcome in ('done', 'left', 'unreadable')) stored,
          latency_ms double precision,
          waited_ms double precision,
          cost_usd double precision
        )`.execute(db);
      await sql`create index search_key_started on live.search (key_id, started_at)`.execute(db);
      // A refusal for a limit is counted, in one row per key, UTC day and reason, so a key's holder
      // who keeps trying past a limit adds no rows.
      await sql`
        create table live.refusal (
          key_id integer not null references live.access_key,
          day date not null,
          reason text not null,
          count integer not null,
          last_at timestamptz not null,
          primary key (key_id, day, reason)
        )`.execute(db);

      // An amount in the spend ledger is a real number of dollars, never negative: one negative,
      // NaN or infinite amount would throw off every budget summed over it. Postgres sorts NaN
      // above every number, so "< 'Infinity'" keeps it out. A check passes on null, so a
      // reservation not yet settled still fits.
      await sql`alter table spend add constraint spend_reserved_usd check (reserved_usd >= 0 and reserved_usd < 'Infinity')`.execute(db);
      await sql`alter table spend add constraint spend_cost_usd check (cost_usd >= 0 and cost_usd < 'Infinity')`.execute(db);

      // Live search's limits, set here and nowhere else: how many searches one key may run at once,
      // what live search may spend in all and in one UTC day, and the most one search can hold in
      // the spend ledger while it runs, which every search must find room for before it starts
      // (live.start_search). That last is measured: in December 2026 a criteria check reserved at
      // most $0.0055, so 50 of them, the parse ($0.003) and the rerank ($0.015) come to about
      // $0.29. The budgets are small while the benchmark comes first on the account; the owner sets
      // the final ones. Anthropic's cap is every job's (PROVIDER_CAP_USD in src/lib/spend.ts, where the
      // owner's jobs pass it to reserve_spend); a test keeps the two equal. To change one, replace
      // this function in a new migration.
      await sql`
        create function live.limits()
        returns table (
          link_at_once integer, total_usd double precision, day_usd double precision, search_usd double precision, anthropic_cap_usd double precision
        )
        language sql immutable set search_path = '' as $$
          select 3, 1.5::double precision, 1::double precision, 0.3::double precision, 15::double precision
        $$`.execute(db);

      // Opens an access link: says whether its key works, and if it does, records when the link was
      // first and last opened.
      await sql`
        create function live.open_link(p_key_hash bytea) returns boolean
        language sql security definer set search_path = '' as $$
          update live.access_key
            set first_opened_at = coalesce(first_opened_at, now()), last_opened_at = now()
            where key_hash = p_key_hash and active
            returning true
        $$`.execute(db);

      // Checks the key, its limits and live search's budgets, and logs the search, in one step
      // before anything is spent. Locking the key's row makes searches of one key that start at
      // the same moment take turns, so they cannot both see room under the key's limits; the
      // ledger's lock makes them take turns with every key's searches and every reservation, so
      // two cannot both see room in a budget.
      //
      // A search starts only if the budgets, and Anthropic's cap, have room for the most it can
      // hold in the ledger (search_usd in live.limits()) and the most each search still running
      // can add. What a running search has reserved is already spent here, so it is counted twice:
      // this can refuse a search that would have fit, but never starts one that the budget cannot
      // see to its end.
      //
      // The refusal is link_not_working, the same for a key that is unknown or revoked so the two
      // cannot be told apart, or the limit that was reached, which is counted in live.refusal.
      // Days are counted in UTC. A search still unfinished after five minutes, longer than the
      // site lets a search run, no longer counts as running: the function running it was killed
      // before it could log its end.
      await sql`
        create function live.start_search(p_key_hash bytea, p_query text)
        returns table (search_id integer, refusal text)
        language plpgsql security definer set search_path = '' as $$
        declare
          v_key live.access_key;
          v_limits record;
          v_today timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
          v_key_today integer;
          v_key_running integer;
          v_running integer;
          v_room double precision;
          v_room_today double precision;
          v_refusal text;
          v_id integer;
        begin
          select * into v_key from live.access_key as k where k.key_hash = p_key_hash for update;
          if not found or not v_key.active then
            return query select null::integer, 'link_not_working'::text;
            return;
          end if;
          perform pg_advisory_xact_lock(hashtext('reserve_spend'));
          select * into v_limits from live.limits();
          select
            count(*) filter (where s.key_id = v_key.id and s.started_at >= v_today and s.counted),
            count(*) filter (where s.key_id = v_key.id and s.outcome is null and s.left_at is null and s.started_at > now() - interval '5 minutes'),
            count(*) filter (where s.outcome is null and s.left_at is null and s.started_at > now() - interval '5 minutes')
          into v_key_today, v_key_running, v_running
          from live.search as s;
          select
            least(
              v_limits.total_usd - coalesce(sum(coalesce(sp.cost_usd, sp.reserved_usd)) filter (where sp.job = 'live-search'), 0),
              v_limits.anthropic_cap_usd - coalesce(sum(coalesce(sp.cost_usd, sp.reserved_usd)) filter (where sp.provider = 'anthropic'), 0)
            ),
            v_limits.day_usd
              - coalesce(sum(coalesce(sp.cost_usd, sp.reserved_usd)) filter (where sp.job = 'live-search' and sp.created_at >= v_today), 0)
          into v_room, v_room_today
          from public.spend as sp;

          if v_key_today >= v_key.daily_limit then
            v_refusal := 'link_day';
          elsif v_key_running >= v_limits.link_at_once then
            v_refusal := 'link_at_once';
          elsif v_room < v_limits.search_usd then
            v_refusal := 'live_total';
          elsif v_room_today < v_limits.search_usd then
            v_refusal := 'live_day';
          elsif least(v_room, v_room_today) < (v_running + 1) * v_limits.search_usd then
            v_refusal := 'live_busy';
          end if;
          if v_refusal is not null then
            insert into live.refusal as r (key_id, day, reason, count, last_at)
              values (v_key.id, (now() at time zone 'UTC')::date, v_refusal, 1, now())
              on conflict (key_id, day, reason) do update set count = r.count + 1, last_at = now();
            return query select null::integer, v_refusal;
            return;
          end if;
          insert into live.search (key_id, query) values (v_key.id, p_query) returning id into v_id;
          return query select v_id, null::text;
        end
        $$`.execute(db);

      // The number of searches a working key may run in a UTC day, or null for a key that is
      // unknown or revoked, for the Search page to state.
      await sql`
        create function live.link_daily_limit(p_key_hash bytea) returns integer
        language sql stable security definer set search_path = '' as $$
          select daily_limit from live.access_key where key_hash = p_key_hash and active
        $$`.execute(db);

      // Records that the visitor left a running search, as soon as the server sees it.
      await sql`
        create function live.leave_search(p_search_id integer) returns void
        language sql security definer set search_path = '' as $$
          update live.search set left_at = now() where id = p_search_id and outcome is null and left_at is null
        $$`.execute(db);

      // Logs how a running search ended. Each search ends once.
      await sql`
        create function live.finish_search(p_search_id integer, p_outcome text, p_latency_ms double precision, p_cost_usd double precision)
        returns void
        language plpgsql security definer set search_path = '' as $$
        begin
          update live.search
            set outcome = p_outcome, finished_at = now(), latency_ms = p_latency_ms, cost_usd = p_cost_usd,
              waited_ms = extract(epoch from coalesce(left_at, now()) - started_at) * 1000
            where id = p_search_id and outcome is null;
          if not found then
            raise exception 'Search % is not running', p_search_id;
          end if;
        end
        $$`.execute(db);

      // Live search's own way into the spend ledger. It works as reserve_spend does, under the
      // same lock, but the job, the budgets and the caps are fixed here, so bench_live chooses only
      // the call: a provider live search uses, the model and the most the call can cost. Returns
      // the reservation's id, or, when a limit would be passed, which one: provider_cap, total or
      // day.
      await sql`
        create function live.reserve_spend(p_provider text, p_model text, p_max_cost_usd double precision)
        returns table (reservation_id integer, refusal text)
        language plpgsql security definer set search_path = '' as $$
        declare
          v_limits record;
          v_cap double precision;
          v_provider_spent double precision;
          v_spent double precision;
          v_spent_today double precision;
          v_refusal text;
          v_id integer;
        begin
          if p_provider is null or p_provider not in ('anthropic', 'voyage') then
            raise exception 'Live search makes no % calls', p_provider;
          end if;
          if p_max_cost_usd is null or not (p_max_cost_usd >= 0 and p_max_cost_usd < 'Infinity') then
            raise exception 'A reservation is a number of dollars, not %', p_max_cost_usd;
          end if;
          perform pg_advisory_xact_lock(hashtext('reserve_spend'));
          select * into v_limits from live.limits();
          v_cap := case p_provider when 'anthropic' then v_limits.anthropic_cap_usd end;
          select coalesce(sum(coalesce(s.cost_usd, s.reserved_usd)), 0) into v_provider_spent
            from public.spend s where s.provider = p_provider;
          select coalesce(sum(coalesce(s.cost_usd, s.reserved_usd)), 0),
              coalesce(sum(coalesce(s.cost_usd, s.reserved_usd)) filter (
                where s.created_at >= (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC')), 0)
            into v_spent, v_spent_today
            from public.spend s where s.job = 'live-search';
          if v_cap is not null and v_provider_spent + p_max_cost_usd > v_cap then
            v_refusal := 'provider_cap';
          elsif v_spent + p_max_cost_usd > v_limits.total_usd then
            v_refusal := 'total';
          elsif v_spent_today + p_max_cost_usd > v_limits.day_usd then
            v_refusal := 'day';
          else
            insert into public.spend (provider, job, model, reserved_usd)
              values (p_provider, 'live-search', p_model, p_max_cost_usd)
              returning id into v_id;
          end if;
          return query select v_id, v_refusal;
        end
        $$`.execute(db);

      // Settles one of live search's own reservations that is still open. Settling it again at the
      // same cost, as a retry after a lost reply does, changes nothing; any other is refused.
      await sql`
        create function live.settle_spend(p_reservation_id integer, p_cost_usd double precision) returns void
        language plpgsql security definer set search_path = '' as $$
        begin
          update public.spend set cost_usd = p_cost_usd, settled_at = now()
            where id = p_reservation_id and job = 'live-search' and (settled_at is null or cost_usd = p_cost_usd);
          if not found then
            raise exception 'Live search has no open reservation %', p_reservation_id;
          end if;
        end
        $$`.execute(db);

      // 0002 made new functions executable by nobody until granted, Supabase's API roles included.
      await sql`grant usage on schema live to bench_live`.execute(db);
      await sql`grant execute on function live.open_link(bytea) to bench_live`.execute(db);
      await sql`grant execute on function live.start_search(bytea, text) to bench_live`.execute(db);
      await sql`grant execute on function live.link_daily_limit(bytea) to bench_live`.execute(db);
      await sql`grant execute on function live.leave_search(integer) to bench_live`.execute(db);
      await sql`
        grant execute on function live.finish_search(integer, text, double precision, double precision) to bench_live`.execute(db);
      await sql`grant execute on function live.reserve_spend(text, text, double precision) to bench_live`.execute(db);
      await sql`grant execute on function live.settle_spend(integer, double precision) to bench_live`.execute(db);
    },
  },
  // What the Results page reads beside the scores: a run's findings, and on each Haiku full funnel
  // result, its recall in the top 100 by how many people its check reviewed. pnpm bench stores a
  // JSON null, not SQL null, on the other results; rows saved before this hold SQL null.
  "0013_review_depth": {
    async up(db) {
      await sql`alter table bench.run add column findings jsonb`.execute(db);
      await sql`alter table bench.result add column recall_by_depth jsonb`.execute(db);
    },
  },
  // The judge check: each model's accuracy when it judges people against criteria whose truth is
  // known.
  "0014_judge_check": {
    async up(db) {
      await sql`create table bench.judge_check (judge text primary key, result jsonb not null)`.execute(db);
      await sql`grant select on bench.judge_check to bench_site`.execute(db);
    },
  },
  // Vector read every embedding on each search, and Postgres reads a table over a quarter of
  // shared_buffers through a small ring of buffers, so none of it stayed in memory. It now reads the
  // signs of each embedding's 512 numbers, a table small enough to stay there, and the full
  // embeddings of only the nearest chunks (docs/providers.md).
  "0015_lighter_search": {
    async up(db) {
      await sql`set local lock_timeout = '5s'`.execute(db);
      await sql`
        create table visible.embedding_sign (
          body_hash bytea primary key references visible.chunk_embedding on delete cascade,
          signs bit(512) not null
        )`.execute(db);
      await sql`grant select on visible.embedding_sign to bench_pipeline`.execute(db);
      // 0002 revoked execute from everyone on functions this login creates, pgvector's included.
      await sql`grant execute on function extensions.binary_quantize(extensions.halfvec) to bench_pipeline`.execute(db);

      // The embed step only ever inserts embeddings, and deletes those no chunk holds, which the
      // foreign key carries over. An update is kept in step too.
      await sql`
        create function visible.fill_embedding_sign() returns trigger
        language plpgsql as $$
        begin
          insert into visible.embedding_sign (body_hash, signs)
          select stored.body_hash, extensions.binary_quantize(stored.embedding)
          from stored
          on conflict (body_hash) do update set signs = excluded.signs;
          return null;
        end
        $$`.execute(db);
      await sql`
        create trigger embedding_sign_on_insert after insert on visible.chunk_embedding
        referencing new table as stored
        for each statement execute function visible.fill_embedding_sign()`.execute(db);
      await sql`
        create trigger embedding_sign_on_update after update on visible.chunk_embedding
        referencing new table as stored
        for each statement execute function visible.fill_embedding_sign()`.execute(db);

      // Creating the triggers locked visible.chunk_embedding against writes, though not reads,
      // until this migration commits, so no embedding can be stored between this fill and them.
      await sql`
        insert into visible.embedding_sign (body_hash, signs)
        select body_hash, extensions.binary_quantize(embedding) from visible.chunk_embedding`.execute(db);
      await sql`analyze visible.embedding_sign`.execute(db);

      // A person scores their best chunk alone, and only the 6,000 chunks whose signs differ least
      // from the query's are scored in full (docs/providers.md); body_hash settles ties, so results
      // never change between runs. A subquery, not a join, reads each embedding, so always by its key,
      // and exists, unlike in, never rescans every filtered chunk for each sign when memory is short.
      await sql`drop function visible.hybrid_people(text, extensions.halfvec, double precision, integer[], integer, integer)`.execute(db);
      await sql`drop function visible.vector_people(extensions.halfvec, double precision, integer[], integer)`.execute(db);
      await sql`
        create function visible.vector_people(query_embedding extensions.halfvec(512), people integer[], max_people integer)
        returns table (person_id integer, score double precision)
        language sql stable as $$
          with nearest as (
            select sign.body_hash
            from visible.embedding_sign as sign
            where people is null
              or exists (select from visible.chunk_search as chunk where chunk.body_hash = sign.body_hash and chunk.person_id = any(people))
            order by bit_count(sign.signs # extensions.binary_quantize(query_embedding)), sign.body_hash
            limit 6000
          ),
          similarity as (
            select nearest.body_hash,
              (
                select 1 - (embedding.embedding operator(extensions.<=>) query_embedding)
                from visible.chunk_embedding as embedding
                where embedding.body_hash = nearest.body_hash
              ) as similarity
            from nearest
          )
          select chunk.person_id, max(similarity.similarity)::float8 as score
          from visible.chunk_search as chunk
          join similarity on similarity.body_hash = chunk.body_hash
          where people is null or chunk.person_id = any(people)
          group by chunk.person_id
          order by score desc, chunk.person_id
          limit max_people
        $$`.execute(db);
      await sql`
        create function visible.hybrid_people(query text, query_embedding extensions.halfvec(512), people integer[], lane_depth integer, max_people integer)
        returns table (person_id integer, score double precision)
        language sql stable as $$
          with lanes as (
            select keyword.person_id, row_number() over (order by keyword.score desc, keyword.person_id) as rank
            from visible.keyword_people(query, people, lane_depth) as keyword
            union all
            select vector.person_id, row_number() over (order by vector.score desc, vector.person_id) as rank
            from visible.vector_people(query_embedding, people, lane_depth) as vector
          )
          select lanes.person_id, sum(1.0 / (60 + lanes.rank))::float8 as score
          from lanes
          group by lanes.person_id
          order by score desc, lanes.person_id
          limit max_people
        $$`.execute(db);
      await sql`grant execute on function visible.vector_people(extensions.halfvec, integer[], integer) to bench_pipeline`.execute(db);
      await sql`grant execute on function visible.hybrid_people(text, extensions.halfvec, integer[], integer, integer) to bench_pipeline`.execute(db);

      // For finding the notes that name a company (the funnel's note seats) without reading every
      // note's text: chunk_search's index holds profiles too. Building it locks visible.chunk against
      // writes, though not reads, until the commit, so it comes last.
      await sql`create index chunk_note_words on visible.chunk using gin (to_tsvector('english', body)) where kind = 'note'`.execute(db);
    },
  },
  // Each result's R-precision (rPrecision in src/lib/results.ts). Rows saved before this hold null.
  // The site's login reads it through its grant on the whole table.
  "0016_r_precision": {
    async up(db) {
      await sql`alter table bench.result add column r_precision double precision`.execute(db);
    },
  },
  // Keyword scores texts with BM25 (docs/pipelines.md), from Neon's lakebase_text extension with its
  // default settings. The index holds the word statistics BM25 needs: how many texts hold each word,
  // and how long texts are. PGlite cannot have the extension, so tests run a stand-in for this
  // migration alone (src/test-helpers/test-database.ts); without lakebase_text it fails.
  "0017_bm25": {
    async up(db) {
      await sql`set local lock_timeout = '5s'`.execute(db);
      await sql`create extension lakebase_text with schema extensions`.execute(db);
      await sql`create index chunk_search_bm25 on visible.chunk_search using lakebase_bm25 (words)`.execute(db);
      // 0002 revoked execute from everyone on functions this login creates, the extension's included.
      // The <@> operator runs the second function.
      await sql`grant execute on function extensions.to_bm25query(tsvector, regclass) to bench_pipeline`.execute(db);
      await sql`
        grant execute on function extensions._lakebase_bm25_evaluate_tsvector(tsvector, extensions.bm25query_tsvector)
        to bench_pipeline`.execute(db);
      // A text's BM25 score for the query's words. <@> gives it negated, for sorting an index scan.
      await sql`
        create function visible.bm25_score(words tsvector, query tsvector) returns double precision
        language sql stable as $$
          select -(words operator(extensions.<@>) extensions.to_bm25query(query, 'visible.chunk_search_bm25'))
        $$`.execute(db);
      await sql`grant execute on function visible.bm25_score(tsvector, tsvector) to bench_pipeline`.execute(db);
    },
  },
  // Keyword as in 0008, with each matching text scored by BM25 in place of ts_rank. Every text that
  // shares a word with the query is scored, through the text index: an index scan ordered by BM25
  // would stop at lakebase_bm25.default_limit texts.
  //
  // to_bm25query names its type without a schema, so the extensions schema must be on the search
  // path where it runs. Setting it here rather than on bm25_score lets Postgres inline bm25_score
  // into this query, which is faster (docs/providers.md).
  "0018_keyword_bm25": {
    async up(db) {
      // The query alone loses the plural s after a word in capitals, as in "VPs" or "CTOs": the
      // stemmer keeps "VPs" as "vps", which no text holds, where "VP" is in many.
      await sql`
        create or replace function visible.keyword_people(query text, people integer[], max_people integer)
        returns table (person_id integer, score double precision)
        language sql stable set search_path = extensions as $$
          with query_words as (
            select to_tsvector('english', regexp_replace(query, '\\m([A-Z]{2,})s\\M', '\\1', 'g')) as words
          ),
          terms as (
            select (
              select string_agg(format('%L', lexeme), ' | ')
              from unnest(tsvector_to_array(query_words.words)) as lexeme
            )::tsquery as terms
            from query_words
          ),
          scored as (
            select chunk.person_id, visible.bm25_score(chunk.words, query_words.words) as score
            from visible.chunk_search as chunk, terms, query_words
            where chunk.words @@ terms.terms
              and (people is null or chunk.person_id = any(people))
          )
          select scored.person_id,
            max(scored.score) * (1 + 0.1 * (count(*) - 1))::float8 as score
          from scored
          group by scored.person_id
          order by score desc, scored.person_id
          limit max_people
        $$`.execute(db);
    },
  },
  // Vector scores every embedding in full again, as in 0008. 0015 compared the query with each
  // embedding's signs first because Supabase could not keep the embeddings in memory; Neon can, and
  // exact scoring is about as fast there (docs/providers.md). A person still scores their best chunk
  // alone. Scoring in a materialized step first keeps the embeddings out of the grouping, as in 0008.
  "0019_exact_vector": {
    async up(db) {
      await sql`set local lock_timeout = '5s'`.execute(db);
      await sql`
        create or replace function visible.vector_people(query_embedding extensions.halfvec(512), people integer[], max_people integer)
        returns table (person_id integer, score double precision)
        language sql stable as $$
          with similarity as materialized (
            select embedding.body_hash,
              1 - (embedding.embedding operator(extensions.<=>) query_embedding) as similarity
            from visible.chunk_embedding as embedding
          )
          select chunk.person_id, max(similarity.similarity)::float8 as score
          from visible.chunk_search as chunk
          join similarity on similarity.body_hash = chunk.body_hash
          where people is null or chunk.person_id = any(people)
          group by chunk.person_id
          order by score desc, chunk.person_id
          limit max_people
        $$`.execute(db);
      await sql`drop trigger embedding_sign_on_insert on visible.chunk_embedding`.execute(db);
      await sql`drop trigger embedding_sign_on_update on visible.chunk_embedding`.execute(db);
      await sql`drop function visible.fill_embedding_sign()`.execute(db);
      await sql`drop table visible.embedding_sign`.execute(db);
      // Undoes 0015's grant. On Neon anyone may run pgvector's functions, so neither changes anything there.
      await sql`revoke execute on function extensions.binary_quantize(extensions.halfvec) from bench_pipeline`.execute(db);
    },
  },
  // Show more: a finished live search keeps its criteria and the funnel's whole order, and each
  // click checks the next 50 people of it as a page. A page is logged in live.search like a search,
  // with the search it continues, so it meets every limit a search meets and counts as one of the
  // link's searches for the day. bench_live still reads no table: it gains two functions.
  "0020_show_more": {
    async up(db) {
      // person_ids is the funnel's order, best first. first_checked is how many of the first of them
      // the search itself checked, and checked how many have been checked so far.
      await sql`
        create table live.ranking (
          search_id integer primary key references live.search,
          criteria jsonb not null,
          person_ids integer[] not null,
          first_checked integer not null,
          checked integer not null,
          check (0 <= first_checked and first_checked <= checked and checked <= cardinality(person_ids))
        )`.execute(db);
      await sql`alter table live.search add column continues integer references live.search`.execute(db);
      await sql`alter table live.search add column checked_to integer`.execute(db);
      await sql`alter table live.search add constraint search_page check ((continues is null) = (checked_to is null))`.execute(db);

      // Keeps the ranking of a search that is still running, as its last step before it is logged
      // as done. Only a search, not a page, has one.
      await sql`
        create function live.keep_ranking(p_search_id integer, p_criteria jsonb, p_person_ids integer[], p_checked integer)
        returns void
        language plpgsql security definer set search_path = '' as $$
        begin
          insert into live.ranking (search_id, criteria, person_ids, first_checked, checked)
            select s.id, p_criteria, p_person_ids, p_checked, p_checked
            from live.search as s
            where s.id = p_search_id and s.outcome is null and s.continues is null;
          if not found then
            raise exception 'Search % is not running', p_search_id;
          end if;
        end
        $$`.execute(db);

      // Starts a page of the people after the first p_have of a search that the key ran and that
      // ended done, in one step before anything is spent. p_have is how many the browser already
      // shows: at least those the search checked and at most those checked so far, so a page that
      // was checked but never reached the browser is checked again, and nobody else twice. Locking
      // the ranking's row makes two clicks on one search take turns, and a page still running, even
      // one its visitor left while its calls finish, refuses the next. The page then starts as
      // live.start_search starts a search, with the same query, under every one of its limits. The
      // refusal is link_not_working; search_gone, the same for a search that is another key's,
      // unfinished or unknown, or a p_have out of range; all_checked; page_running; or one of
      // live.start_search's.
      await sql`
        create function live.start_page(p_key_hash bytea, p_search_id integer, p_have integer)
        returns table (page_id integer, page_query text, page_criteria jsonb, page_people integer[], remaining integer, refusal text)
        language plpgsql security definer set search_path = '' as $$
        declare
          v_found record;
          v_started record;
          v_checked_to integer;
        begin
          if not exists (select from live.access_key as k where k.key_hash = p_key_hash and k.active) then
            refusal := 'link_not_working';
            return next;
            return;
          end if;
          select r.criteria, r.person_ids, r.first_checked, r.checked, s.query into v_found
            from live.ranking as r
            join live.search as s on s.id = r.search_id
            join live.access_key as k on k.id = s.key_id
            where r.search_id = p_search_id and k.key_hash = p_key_hash and s.outcome = 'done'
            for update of r;
          if not found then
            refusal := 'search_gone';
            return next;
            return;
          end if;
          if p_have is null or p_have < v_found.first_checked or p_have > v_found.checked then
            refusal := 'search_gone';
            return next;
            return;
          end if;
          if p_have >= cardinality(v_found.person_ids) then
            refusal := 'all_checked';
            return next;
            return;
          end if;
          -- Five minutes, as in live.start_search: a page unfinished after that, longer than the site
          -- lets one run, was killed before it could log its end, and must not block the search.
          if exists (
            select from live.search as p
            where p.continues = p_search_id and p.outcome is null and p.started_at > now() - interval '5 minutes'
          ) then
            refusal := 'page_running';
            return next;
            return;
          end if;
          select * into v_started from live.start_search(p_key_hash, v_found.query);
          if v_started.refusal is not null then
            refusal := v_started.refusal;
            return next;
            return;
          end if;
          -- 50 is the fixed review's page size (REVIEWS.fixed in src/lib/review-rule.ts), the number
          -- the search itself checked.
          v_checked_to := least(p_have + 50, cardinality(v_found.person_ids));
          update live.search as s set continues = p_search_id, checked_to = v_checked_to where s.id = v_started.search_id;
          page_id := v_started.search_id;
          page_query := v_found.query;
          page_criteria := v_found.criteria;
          page_people := v_found.person_ids[p_have + 1 : v_checked_to];
          remaining := cardinality(v_found.person_ids) - v_checked_to;
          return next;
        end
        $$`.execute(db);

      // As in 0012, and a page that ends done moves its search's ranking on past the people it
      // checked, in the same step. One that ends any other way leaves them to be checked again.
      // greatest() keeps checked from moving back when a page checked people again that a browser
      // never received, below those checked since.
      await sql`
        create or replace function live.finish_search(p_search_id integer, p_outcome text, p_latency_ms double precision, p_cost_usd double precision)
        returns void
        language plpgsql security definer set search_path = '' as $$
        declare
          v_ended live.search;
        begin
          update live.search
            set outcome = p_outcome, finished_at = now(), latency_ms = p_latency_ms, cost_usd = p_cost_usd,
              waited_ms = extract(epoch from coalesce(left_at, now()) - started_at) * 1000
            where id = p_search_id and outcome is null
            returning * into v_ended;
          if not found then
            raise exception 'Search % is not running', p_search_id;
          end if;
          if p_outcome = 'done' and v_ended.continues is not null then
            update live.ranking as r set checked = greatest(r.checked, v_ended.checked_to) where r.search_id = v_ended.continues;
          end if;
        end
        $$`.execute(db);

      await sql`grant execute on function live.keep_ranking(integer, jsonb, integer[], integer) to bench_live`.execute(db);
      await sql`grant execute on function live.start_page(bytea, integer, integer) to bench_live`.execute(db);
    },
  },
};

export async function migrateToLatest(db: Kysely<Database>): Promise<void> {
  const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } });
  const { error } = await migrator.migrateToLatest();
  if (error) throw new Error("Database migration failed", { cause: error });
}
