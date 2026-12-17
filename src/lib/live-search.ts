import { sql, type Kysely } from "kysely";
import { hashKey } from "./access-keys";
import { DEPTH } from "./bench";
import { CHECK_SETTINGS, liveChecker, type CriteriaChecker } from "./criteria-check";
import { passesMustHaves, REVIEWS } from "./full-funnel";
import type { LiveDatabase, LiveSearchOutcome, PipelineDatabase } from "./db";
import type { ShownPerson } from "./examples";
import { QueryParseError, queryParser, type Criterion, type QueryParser } from "./funnel-criteria";
import { search } from "./pipelines";
import type { CheckedPerson, SearchDetail } from "./search-detail";
import { BudgetExceededError, type Job, type ProviderCall } from "./spend";
import type { VisibleRecord } from "./visible-record";
import { voyageClient } from "./voyage";

// Live search: a visitor with an access link types a search, which runs through the full funnel
// on Haiku, as the stored examples did, and streams its stages to the page. The website reaches
// the database through two logins: bench_pipeline to search the visible record, and bench_live,
// which can only call live search's and the spend ledger's functions (migration 0012_live_search).

// Live search's own job in the spend ledger, so visitors cannot spend the benchmark's budget. Its
// login reserves through live.reserve_spend, which holds it to the budgets in live.limits().
export const LIVE_SEARCH_JOB = "live-search";

// A search runs 10 to 35 seconds. Past this it is stopped: it starts no new paid call and ends
// with what it has. The route's maxDuration leaves room for calls in flight to finish.
export const SEARCH_TIME_LIMIT_MS = 90_000;

// Voyage's rate limits depend on the account. Without a payment method it allows 3 requests a
// minute, too few for visitors searching at the same time, so live search assumes Tier 1.
const VOYAGE_TIER = "1";

export const MAX_QUERY_LENGTH = 300;

// The cookie that keeps an access link's key after the link is opened, for 90 days. The __Host-
// prefix makes the browser keep it only if it is Secure, for the whole site and this host alone;
// httpOnly keeps it from the page's scripts.
export const ACCESS_COOKIE = "__Host-live-key";
export const ACCESS_COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 90 * 24 * 60 * 60 } as const;

// A query is untrusted text. It only ever reaches the model as quoted data to be read into
// criteria, which code then checks against fixed fields and values.
export function readQuery(value: unknown): { ok: true; query: string } | { ok: false; message: string } {
  const query = typeof value === "string" ? value.trim() : "";
  if (query === "") return { ok: false, message: "Type a search first." };
  if (query.length > MAX_QUERY_LENGTH) {
    return { ok: false, message: `A search can be at most ${MAX_QUERY_LENGTH} characters long; this one has ${query.length}.` };
  }
  if (/\p{Cc}/u.test(query)) return { ok: false, message: "A search must be plain text on one line." };
  return { ok: true, query };
}

// Opens an access link: whether its key works, that is exists and has not been revoked. The
// database records when a working link was first and last opened.
export async function openLink(live: Kysely<LiveDatabase>, key: string): Promise<boolean> {
  const { rows } = await sql<{ works: boolean | null }>`select live.open_link(${hashKey(key)}) as works`.execute(live);
  return rows[0]?.works === true;
}

// The number of searches the key may run in a UTC day, or null when it is unknown or revoked.
export async function linkDailySearches(live: Kysely<LiveDatabase>, key: string): Promise<number | null> {
  const { rows } = await sql<{ searches: number | null }>`select live.link_daily_limit(${hashKey(key)}) as searches`.execute(live);
  return rows[0]?.searches ?? null;
}

export type OpenedSearch = { id: number; query: string };
export type Opened = { ok: true; search: OpenedSearch } | { ok: false; status: 400 | 401 | 403 | 429 | 500 | 503; message: string };

// Why a search was refused before it began, with the status and the sentence the visitor is sent.
// All but no_link are live.start_search's refusals. Only live_total promises nothing for later.
export const REFUSALS = {
  no_link: { status: 401, message: "Live search needs an invite link. The examples below work for everyone." },
  link_not_working: { status: 403, message: "This link does not work. Ask the sender for a new one." },
  link_day: { status: 429, message: "This invite link has run all of its searches for today. It can search again after midnight UTC." },
  link_at_once: {
    status: 429,
    message:
      "This link already has as many searches running as it may run at once. One may be a search you left or reloaded, " +
      "which stops within a few seconds. Try again then.",
  },
  live_busy: { status: 503, message: "Live search is busy with other searches. Try again in a minute." },
  live_day: {
    status: 503,
    message: "Live search has reached its spending limit for today. It can search again after midnight UTC. The examples below still work.",
  },
  live_total: { status: 503, message: "Live search has used all the money set aside for it, so it is closed. The examples below still work." },
} as const;

// Checks the query, then the key and its limits on the server, and logs the search, all before
// anything is spent. The cookie that carries the key decides nothing by itself.
export async function openLiveSearch(live: Kysely<LiveDatabase>, key: string | undefined, rawQuery: unknown): Promise<Opened> {
  if (key === undefined) return { ok: false, ...REFUSALS.no_link };
  const query = readQuery(rawQuery);
  if (!query.ok) return { ok: false, status: 400, message: query.message };
  const { rows } = await sql<{ search_id: number; refusal: null } | { search_id: null; refusal: Exclude<keyof typeof REFUSALS, "no_link"> }>`
    select * from live.start_search(${hashKey(key)}, ${query.query})
  `.execute(live);
  const started = rows[0];
  if (!started) throw new Error("live.start_search returned no row");
  if (started.search_id === null) return { ok: false, ...REFUSALS[started.refusal] };
  return { ok: true, search: { id: started.search_id, query: query.query } };
}

// What a log line on live search's path says about an error: its kind and, from the database, its
// code. Never its message, which can hold the visitor's query or a provider's reply, and the host
// keeps its logs where the owner alone should read queries: in live.search.
export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  return "code" in error ? `${error.name} ${String(error.code)}` : error.name;
}

// One person's check as soon as it ends, before the search has its final ranking.
export type LiveCheck = Pick<CheckedPerson, "personId" | "outcome" | "problem" | "results" | "passesMustHaves">;

// What the page is sent, one line of JSON each, in this order: the criteria read from the query,
// the people found and sent to the criteria check, each person's check as it ends, in any order,
// then the result, or a sentence saying why the search stopped.
export type LiveEvent =
  | { stage: "criteria"; criteria: Criterion[] }
  | { stage: "people"; people: ShownPerson[] }
  | { stage: "check"; check: LiveCheck }
  | { stage: "done"; detail: SearchDetail; latencyMs: number; usage: ProviderCall[] }
  | { stage: "failed"; message: string };

export type LiveSearchDeps = {
  pipeline: Kysely<PipelineDatabase>;
  live: Kysely<LiveDatabase>;
  fetch: typeof globalThis.fetch;
  anthropicKey: string;
  voyageKey: string;
};

// Runs an opened search, sends each stage to emit as it ends, and logs how it ended, its latency
// and what it counts in the spend ledger. A failure reaches the visitor as a plain sentence,
// never a provider's words; this throws only when the log cannot be written. Once visitorLeft
// fires or the time limit passes, it starts no new paid call; calls in flight finish and are
// paid for.
export async function runLiveSearch(deps: LiveSearchDeps, opened: OpenedSearch, emit: (event: LiveEvent) => void, visitorLeft: AbortSignal): Promise<void> {
  const timeLimit = AbortSignal.timeout(SEARCH_TIME_LIMIT_MS);
  // Tells the database the moment the visitor leaves, so the search stops counting toward its
  // link's searches running at once while calls in flight finish. A failure is kept to report at
  // the end, beside the search's own.
  let leaving: Promise<unknown> = Promise.resolve(null);
  visitorLeft.addEventListener(
    "abort",
    () => {
      leaving = sql`select live.leave_search(${opened.id})`.execute(deps.live).then(
        () => null,
        (error: unknown) => error,
      );
    },
    { once: true },
  );
  let countedUsd = 0;
  const ledger = { live: deps.live };
  const job: Job = {
    name: LIVE_SEARCH_JOB,
    log: console.log,
    quiet: true,
    signal: AbortSignal.any([visitorLeft, timeLimit]),
    count: (usd) => {
      countedUsd += usd;
    },
  };
  const parse = queryParser({ fetch: deps.fetch, apiKey: deps.anthropicKey, ledger, job });
  const checker = liveChecker({ fetch: deps.fetch, apiKey: deps.anthropicKey, ledger, job, settings: CHECK_SETTINGS.haiku });
  // The parser and the checker are wrapped only to send their stage as soon as it ends.
  let criteria: Criterion[] = [];
  const parseAndSend: QueryParser = async (query) => {
    const parsed = await parse(query);
    criteria = parsed.criteria;
    emit({ stage: "criteria", criteria });
    return parsed;
  };
  const checkAndSend: CriteriaChecker = {
    settings: checker.settings,
    async check(query, checkedCriteria, records, onCheck, pages) {
      emit({ stage: "people", people: await withHeadlines(deps.pipeline, records) });
      return checker.check(query, checkedCriteria, records, onCheck, pages);
    },
  };

  let outcome: LiveSearchOutcome;
  let latencyMs: number | null = null;
  try {
    const result = await search(
      deps.pipeline,
      { pipeline: "full_funnel_haiku", query: opened.query, limit: DEPTH, review: REVIEWS.fixed },
      {
        voyage: voyageClient({ fetch: deps.fetch, apiKey: deps.voyageKey, ledger, job, tier: VOYAGE_TIER }),
        parse: parseAndSend,
        checkers: { full_funnel_haiku: checkAndSend },
        onCheck: (check) => emit({ stage: "check", check: { ...check, passesMustHaves: passesMustHaves(criteria, check) } }),
      },
    );
    if (!result.detail) throw new Error("The full funnel returned no criteria check");
    emit({ stage: "done", detail: result.detail, latencyMs: result.latencyMs, usage: result.usage.calls });
    outcome = "done";
    latencyMs = result.latencyMs;
  } catch (error) {
    // Only a search that ended through the visitor, by leaving or by a query that could not be
    // read, counts toward their link's searches for the day (counted in live.search).
    const notCounted = "It does not count toward this link's searches.";
    if (error instanceof BudgetExceededError) {
      outcome = "budget";
      // live.start_search leaves room for every running search, so this comes only from a search
      // that reserved more than search_usd in live.limits(), or from other jobs spending up to
      // Anthropic's cap meanwhile.
      emit({ stage: "failed", message: `Live search reached its spending limit while this search ran, so it stopped. ${notCounted}` });
    } else if (timeLimit.aborted) {
      outcome = "timed_out";
      emit({ stage: "failed", message: `The search took too long, so it was stopped. ${notCounted} Try again in a minute.` });
    } else if (visitorLeft.aborted) {
      outcome = "left";
    } else if (error instanceof QueryParseError) {
      outcome = "unreadable";
      emit({ stage: "failed", message: "The search could not be read into criteria. Try putting it another way." });
    } else {
      outcome = "failed";
      emit({ stage: "failed", message: `A service the search relies on failed, so the search stopped. ${notCounted} Try again in a minute.` });
    }
    if (outcome !== "left") console.error(`Live search ${opened.id} ended ${outcome}: ${errorKind(error)}`);
  }
  const leaveError = await leaving;
  if (leaveError !== null) console.error(`Live search ${opened.id} could not be marked as left: ${errorKind(leaveError)}`);
  await sql`select live.finish_search(${opened.id}, ${outcome}, ${latencyMs}, ${countedUsd})`.execute(deps.live);
}

// The people sent to the criteria check, as the page draws them: the records the check reads,
// with each person's headline.
async function withHeadlines(pipeline: Kysely<PipelineDatabase>, records: VisibleRecord[]): Promise<ShownPerson[]> {
  if (records.length === 0) return [];
  const ids = records.map((record) => record.personId);
  const people = await pipeline.selectFrom("visible.person").select(["id", "headline"]).where("id", "in", ids).execute();
  return records.map((record) => {
    const headline = people.find((person) => person.id === record.personId)?.headline;
    if (headline === undefined) throw new Error(`Person ${record.personId} has no visible record`);
    return { personId: record.personId, name: record.name, headline, parts: record.parts };
  });
}
