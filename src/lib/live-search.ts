import { propagateAttributes, startActiveObservation } from "@langfuse/tracing";
import { sql, type Kysely } from "kysely";
import { z } from "zod";
import { hashKey } from "./access-keys";
import { CHECK_SETTINGS, liveChecker, type CriteriaChecker, type PersonCheck } from "./criteria-check";
import { passesMustHaves, REVIEWS } from "./full-funnel";
import type { LiveDatabase, LiveSearchOutcome, PipelineDatabase } from "./db";
import type { ShownPerson } from "./examples";
import { FUNNEL_SETTINGS } from "./funnel";
import { Criterion, QueryParseError, queryParser, type QueryParser } from "./funnel-criteria";
import { search } from "./pipelines";
import type { CheckedPerson, SearchDetail } from "./search-detail";
import { BudgetExceededError, type Job, type ProviderCall } from "./spend";
import { readRecords, type VisibleRecord } from "./visible-record";
import { voyageClient } from "./voyage";

// Live search: a visitor with an access link types a search, which runs through the full funnel
// on Haiku, as the stored examples did, and streams its stages to the page. Show more then checks
// the next 50 people of the search's ranking, a page at a time. The website reaches the database
// through two logins: bench_pipeline to search the visible record, and bench_live, which can only
// call live search's and the spend ledger's functions (migrations 0012_live_search and 0020_show_more).

// Live search's own job in the spend ledger, so visitors cannot spend the benchmark's budget. Its
// login reserves through live.reserve_spend, which holds it to the budgets in live.limits().
export const LIVE_SEARCH_JOB = "live-search";

// A search runs 10 to 35 seconds. Past this it is stopped: it starts no new paid call and ends
// with what it has. The route's maxDuration leaves room for calls in flight to finish.
export const SEARCH_TIME_LIMIT_MS = 90_000;

// Voyage's rate limits depend on the account. Without a payment method it allows 3 requests a
// minute, too few for visitors searching at the same time, so live search assumes Tier 1.
const VOYAGE_TIER = "1";

// Live search checks its 50 people 25 at a time, the account's whole limit on requests in flight
// (see CONCURRENCY in criteria-check.ts), so they take two rounds rather than three: 10.6 s rather
// than 13.2 on 2026-12-17. Two searches at once share the limit, as they did at 20: the calls past
// it are refused with 429 and waited out, and both searches finished.
const CHECK_CONCURRENCY = 25;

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
type Refused = { ok: false; status: 400 | 401 | 403 | 404 | 409 | 429 | 503; message: string };
export type Opened = { ok: true; search: OpenedSearch } | Refused;

// Why a search or a page of more people was refused before it began, with the status and the
// sentence the visitor is sent. no_link is the site's own. live.start_search gives the next six,
// and live.start_page gives link_not_working, the last three, and live.start_search's for its page.
// Only live_total promises nothing for later.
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
  search_gone: { status: 404, message: "This search cannot show more people. Search again to see more." },
  all_checked: { status: 404, message: "Everyone this search found has been checked." },
  page_running: { status: 409, message: "This search is already checking more people. Try again once that ends." },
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

// A page of more people: the next people of a finished search's ranking, checked with its query
// and criteria as they were read the first time, and how many of the ranking are left after it.
export type OpenedPage = { id: number; searchId: number; query: string; criteria: Criterion[]; personIds: number[]; remaining: number };
export type OpenedMore = { ok: true; page: OpenedPage } | Refused;

// Starts a page of more people of a search, after the same checks as a search and before anything
// is spent. The browser sends which search to continue and how many of its people it shows; the
// database decides whether it is the key's own, finished search and whether that number is one it
// may ask from (live.start_page).
export async function openLivePage(live: Kysely<LiveDatabase>, key: string | undefined, rawSearchId: unknown, rawHave: unknown): Promise<OpenedMore> {
  if (key === undefined) return { ok: false, ...REFUSALS.no_link };
  const searchId = z.int32().positive().safeParse(rawSearchId);
  const have = z.int32().nonnegative().safeParse(rawHave);
  if (!searchId.success || !have.success) {
    return { ok: false, status: 400, message: "The search to continue was sent in a form the site could not read. Reload the page and search again." };
  }
  const { rows } = await sql<
    | { page_id: number; page_query: string; page_criteria: unknown; page_people: number[]; remaining: number; refusal: null }
    | { page_id: null; refusal: Exclude<keyof typeof REFUSALS, "no_link"> }
  >`
    select * from live.start_page(${hashKey(key)}, ${searchId.data}, ${have.data})
  `.execute(live);
  const started = rows[0];
  if (!started) throw new Error("live.start_page returned no row");
  if (started.page_id === null) return { ok: false, ...REFUSALS[started.refusal] };
  return {
    ok: true,
    page: {
      id: started.page_id,
      searchId: searchId.data,
      query: started.page_query,
      criteria: z.array(Criterion).parse(started.page_criteria),
      personIds: started.page_people,
      remaining: started.remaining,
    },
  };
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

// What the page is sent, one line of JSON each. A search sends, in this order, the criteria read
// from the query, the people found and sent to the criteria check, each person's check as it ends,
// in any order, then the result, with the search's id and how many people of its ranking are left
// unchecked, or a sentence saying why the search stopped. A page of more people sends its people,
// their checks, then its end, with how many are left after it, or the sentence.
export type LiveEvent =
  | { stage: "criteria"; criteria: Criterion[] }
  | { stage: "people"; people: ShownPerson[] }
  | { stage: "check"; check: LiveCheck }
  | { stage: "done"; detail: SearchDetail; latencyMs: number; usage: ProviderCall[]; searchId: number; remaining: number }
  | { stage: "more"; latencyMs: number; usage: ProviderCall[]; remaining: number }
  | { stage: "failed"; message: string };

export type LiveSearchDeps = {
  pipeline: Kysely<PipelineDatabase>;
  live: Kysely<LiveDatabase>;
  fetch: typeof globalThis.fetch;
  anthropicKey: string;
  voyageKey: string;
};

const peopleEvent = (records: VisibleRecord[]): LiveEvent => ({
  stage: "people",
  people: records.map(({ personId, name, headline, parts }) => ({ personId, name, headline, parts })),
});

const checkEvent = (criteria: Criterion[], check: PersonCheck): LiveEvent => ({
  stage: "check",
  check: { ...check, passesMustHaves: passesMustHaves(criteria, check) },
});

// Runs an opened search and sends each stage to emit as it ends. It ends by keeping the search's
// ranking, so Show more can go on down it: the funnel's whole order, from the final ranking. Those
// who passed come first there, and all of them were checked, so everyone after the checked people
// keeps the funnel's order.
export async function runLiveSearch(deps: LiveSearchDeps, opened: OpenedSearch, emit: (event: LiveEvent) => void, visitorLeft: AbortSignal): Promise<void> {
  await runLogged(deps, { id: opened.id, searchId: opened.id, query: opened.query, name: "live-search", tag: "search" }, emit, visitorLeft, async (job, checker) => {
    const ledger = { live: deps.live };
    const parse = queryParser({ fetch: deps.fetch, apiKey: deps.anthropicKey, ledger, job });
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
        emit(peopleEvent(records));
        return checker.check(query, checkedCriteria, records, onCheck, pages);
      },
    };

    // The limit is the whole pool, so the result holds everyone the funnel found. It only cuts the
    // final ranking short: the search reads and checks the same 50 people whatever it is.
    const result = await search(
      deps.pipeline,
      { pipeline: "full_funnel_haiku", query: opened.query, limit: FUNNEL_SETTINGS.poolSize, review: REVIEWS.fixed },
      {
        voyage: voyageClient({ fetch: deps.fetch, apiKey: deps.voyageKey, ledger, job, tier: VOYAGE_TIER }),
        parse: parseAndSend,
        checkers: { full_funnel_haiku: checkAndSend },
        onCheck: (check) => emit(checkEvent(criteria, check)),
      },
    );
    if (!result.detail) throw new Error("The full funnel returned no criteria check");
    const checked = result.detail.checked.map((person) => person.personId);
    const wasChecked = new Set(checked);
    const ranking = [...checked, ...result.people.map((person) => person.personId).filter((personId) => !wasChecked.has(personId))];
    await sql`
      select live.keep_ranking(${opened.id}, ${JSON.stringify(result.detail.criteria)}::jsonb, ${ranking}::integer[], ${checked.length})
    `.execute(deps.live);
    const remaining = ranking.length - checked.length;
    return {
      latencyMs: result.latencyMs,
      people: { found: ranking.length, checked: checked.length, passed: result.detail.checked.filter((person) => person.passesMustHaves).length, remaining },
      event: { stage: "done", detail: result.detail, latencyMs: result.latencyMs, usage: result.usage.calls, searchId: opened.id, remaining },
    };
  });
}

// Runs an opened page of more people: reads their visible records, as the search read its own,
// and checks them against the search's criteria, sending each stage to emit as it ends. Its
// latency is the search's measure: reading the records and the check. A page where no check got
// an answer, as when the service cannot be reached, fails: its people stay to be checked again,
// and it does not count toward the link's searches.
export async function runLivePage(deps: LiveSearchDeps, page: OpenedPage, emit: (event: LiveEvent) => void, visitorLeft: AbortSignal): Promise<void> {
  await runLogged(deps, { id: page.id, searchId: page.searchId, query: page.query, name: "live-page", tag: "show-more" }, emit, visitorLeft, async (_job, checker) => {
    const readStarted = performance.now();
    const records = await readRecords(deps.pipeline, page.personIds);
    const people = page.personIds.map((personId) => {
      const record = records.get(personId);
      if (!record) throw new Error(`Person ${personId} has no visible record`);
      return record;
    });
    const readMs = performance.now() - readStarted;
    emit(peopleEvent(people));
    const run = await checker.check(page.query, page.criteria, people, (check) => emit(checkEvent(page.criteria, check)));
    if (run.calls.length === 0) throw new Error("No check of the page got an answer");
    const latencyMs = readMs + run.latencyMs;
    return {
      latencyMs,
      people: { checked: run.checks.length, passed: run.checks.filter((check) => passesMustHaves(page.criteria, check)).length, remaining: page.remaining },
      event: { stage: "more", latencyMs, usage: run.calls, remaining: page.remaining },
    };
  });
}

// How a search or a page ended: its latency, its last event, and its counts of people for its trace.
type Ended = { latencyMs: number; people: Record<string, number>; event: LiveEvent };

// Runs a search or a page, logs how it ended, its latency and what it counts in the spend ledger,
// and only then sends its last event, so the page is never shown a result the log does not hold.
// A failure reaches the visitor as a plain sentence, never a provider's words; this throws only
// when the log cannot be written. Once visitorLeft fires or the time limit passes, run starts no
// new paid call; calls in flight finish and are paid for.
//
// The run is the root of one trace in Langfuse (docs/providers.md), which every step's observation
// joins. A page's trace shares its search's session, and each trace holds its own row's id.
async function runLogged(
  deps: LiveSearchDeps,
  { id, searchId, query, name, tag }: { id: number; searchId: number; query: string; name: "live-search" | "live-page"; tag: "search" | "show-more" },
  emit: (event: LiveEvent) => void,
  visitorLeft: AbortSignal,
  run: (job: Job, checker: CriteriaChecker) => Promise<Ended>,
): Promise<void> {
  await startActiveObservation(name, (root) =>
    propagateAttributes({ traceName: name, tags: [tag], sessionId: `live-search-${searchId}`, metadata: { searchLogId: id } }, async () => {
      root.update({ input: query });
      const timeLimit = AbortSignal.timeout(SEARCH_TIME_LIMIT_MS);
      // Tells the database the moment the visitor leaves, so the search stops counting toward its
      // link's searches running at once while calls in flight finish. A failure is kept to report at
      // the end, beside the search's own.
      let leaving: Promise<unknown> = Promise.resolve(null);
      visitorLeft.addEventListener(
        "abort",
        () => {
          leaving = sql`select live.leave_search(${id})`.execute(deps.live).then(
            () => null,
            (error: unknown) => error,
          );
        },
        { once: true },
      );
      let countedUsd = 0;
      const job: Job = {
        name: LIVE_SEARCH_JOB,
        log: console.log,
        quiet: true,
        signal: AbortSignal.any([visitorLeft, timeLimit]),
        count: (usd) => {
          countedUsd += usd;
        },
      };

      const checker = liveChecker({
        fetch: deps.fetch,
        apiKey: deps.anthropicKey,
        ledger: { live: deps.live },
        job,
        settings: CHECK_SETTINGS.haiku,
        concurrency: CHECK_CONCURRENCY,
      });

      let outcome: LiveSearchOutcome;
      let ended: Ended | null = null;
      try {
        ended = await run(job, checker);
        outcome = "done";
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
          emit({ stage: "failed", message: "The search could not be split into criteria. Try putting it another way." });
        } else {
          outcome = "failed";
          emit({ stage: "failed", message: `A service the search relies on failed, so the search stopped. ${notCounted} Try again in a minute.` });
        }
        if (outcome !== "left") {
          console.error(`Live search ${id} ended ${outcome}: ${errorKind(error)}`);
          root.update({ level: "ERROR", statusMessage: `${outcome}: ${errorKind(error)}` });
        }
      }
      const leaveError = await leaving;
      if (leaveError !== null) console.error(`Live search ${id} could not be marked as left: ${errorKind(leaveError)}`);
      await sql`select live.finish_search(${id}, ${outcome}, ${ended?.latencyMs ?? null}, ${countedUsd})`.execute(deps.live);
      root.update({ output: { outcome, ...ended?.people, latencyMs: ended?.latencyMs, costUsd: countedUsd } });
      if (ended) emit(ended.event);
    }),
  );
}
