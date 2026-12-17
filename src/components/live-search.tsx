"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { CriteriaChips, MissesDivider, Part, PersonRow, SearchCost } from "@/components/search-result";
import type { ShownPerson } from "@/lib/examples";
import { formatLatency, formatUsd } from "@/lib/format";
import type { Criterion } from "@/lib/funnel-criteria";
import type { LiveCheck, LiveEvent } from "@/lib/live-search";
import { REVIEWS, reviewDone } from "@/lib/review-rule";

// The search box for a visitor whose access link unlocked live search. It sends the search to
// /api/search and draws each stage as the server streams it: the criteria, the people to check,
// each person's check as it ends, then the final ranking with its time and cost. Show more then
// checks the next people of the same ranking, a page at a time, and adds them to it. Only types
// and the review rule, which imports only types, come from the server's modules.

type Done = Extract<LiveEvent, { stage: "done" }>;
type More = Extract<LiveEvent, { stage: "more" }>;
export type Search = {
  query: string;
  // What is running: the search itself, a page of more people (Show more), or nothing.
  running: "search" | "more" | null;
  criteria: Criterion[] | null;
  // Everyone sent to the criteria check, in the ranking's order, page after page.
  people: ShownPerson[] | null;
  // How many of the people are merged into the final ranking: those whose search or page has ended.
  merged: number;
  checks: Record<number, LiveCheck>;
  done: Done | null;
  // How many people of the ranking are still unchecked, once the search is done.
  remaining: number;
  // The last page of more people that ended, with how many people it checked.
  lastPage: (More & { people: number }) | null;
  problem: string | null;
  // Whether Show more was refused in a way trying again cannot change: the link or the search no
  // longer works.
  moreRefused: boolean;
};

// Kept in step with MAX_QUERY_LENGTH in src/lib/live-search.ts, which the server enforces.
const MAX_QUERY_LENGTH = 300;
const COULD_NOT_START = "The search could not start. Try again in a minute.";
const LOST = "The connection to the site was lost before the search finished. Try again in a minute.";
const UNREADABLE = "The site sent part of the search in a form this page could not read, so it stopped showing it. Try again in a minute.";

export function LiveSearch({ dailySearches }: { dailySearches: number }) {
  const [search, setSearch] = useState<Search | null>(null);
  // The running search or page, or null. A second submit or click while one runs is ignored, so
  // the buttons stay enabled and keep keyboard focus.
  const running = useRef<AbortController | null>(null);
  // Leaving the page stops the search, and the server then starts no new paid call.
  useEffect(() => () => running.current?.abort(), []);
  // The final ranking moves the rows. The open row nearest the top of the screen is noted before
  // it, and scrolled back to the same place after, so the page does not jump under a reader.
  const reading = useRef<{ row: Element; top: number } | null>(null);
  useLayoutEffect(() => {
    const kept = reading.current;
    if (!kept) return;
    reading.current = null;
    window.scrollBy(0, kept.row.getBoundingClientRect().top - kept.top);
  }, [search]);
  const summary = useRef<HTMLParagraphElement>(null);

  function keepOpenRow() {
    const row = [...document.querySelectorAll("#live-people details[open]")].find((open) => open.getBoundingClientRect().bottom > 0);
    reading.current = row ? { row, top: row.getBoundingClientRect().top } : null;
  }

  // Sends one request to /api/search, showing start and then each line it streams back, and
  // returns what is shown at the end. failed gives what to show when it stops early, with the
  // HTTP status of a refusal.
  async function stream(body: { query: string } | { searchId: number; have: number }, start: Search, failed: (current: Search, problem: string, status: number | null) => Search) {
    const stop = new AbortController();
    running.current = stop;
    let current = start;
    const show = (next: Search) => {
      current = next;
      setSearch(next);
    };
    show(start);
    try {
      const response = await fetch("/api/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: stop.signal,
      });
      if (!response.ok || !response.body) {
        const refusal: unknown = await response.json().catch(() => null);
        const message = typeof refusal === "object" && refusal !== null && "message" in refusal ? String(refusal.message) : null;
        show(failed(current, message ?? COULD_NOT_START, response.status));
        return current;
      }
      const lines = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      for (;;) {
        const { value, done } = await lines.read();
        if (done) break;
        buffered += value;
        const complete = buffered.split("\n");
        buffered = complete.pop() ?? "";
        for (const line of complete) {
          let event: LiveEvent;
          try {
            // The server wrote this line from a LiveEvent; its schema lives in server-only modules.
            event = JSON.parse(line) as LiveEvent;
          } catch (error) {
            console.error("Live search sent a line that is not JSON:", error);
            show(failed(current, UNREADABLE, null));
            await lines.cancel();
            return current;
          }
          const people = current.people ?? [];
          if (event.stage === "criteria") show({ ...current, criteria: event.criteria });
          else if (event.stage === "people") show({ ...current, people: [...people, ...event.people] });
          else if (event.stage === "check") show({ ...current, checks: { ...current.checks, [event.check.personId]: event.check } });
          else if (event.stage === "done") {
            keepOpenRow();
            show({ ...current, running: null, done: event, merged: people.length, remaining: event.remaining });
          } else if (event.stage === "more") {
            keepOpenRow();
            const lastPage = { ...event, people: people.length - current.merged };
            show({ ...current, running: null, merged: people.length, remaining: event.remaining, lastPage });
          } else show(failed(current, event.message, null));
        }
      }
      if (current.running) show(failed(current, LOST, null));
    } catch (error) {
      if (stop.signal.aborted) return current;
      console.error("Live search failed in the browser:", error);
      show(failed(current, LOST, null));
    } finally {
      running.current = null;
    }
    return current;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current) return;
    const query = String(new FormData(event.currentTarget).get("query") ?? "");
    const start: Search = {
      query,
      running: "search",
      criteria: null,
      people: null,
      merged: 0,
      checks: {},
      done: null,
      remaining: 0,
      lastPage: null,
      problem: null,
      moreRefused: false,
    };
    await stream({ query }, start, (current, problem) => ({ ...current, running: null, problem }));
  }

  // The server is told how many people the page already shows, so a page that never arrived is
  // checked again. A page that stops early leaves the result as it was before the click, so trying
  // again checks the same people.
  async function showMore() {
    if (running.current || !search?.done) return;
    const before: Search = { ...search, problem: null };
    const body = { searchId: search.done.searchId, have: search.merged };
    const shown = await stream(body, { ...before, running: "more" }, (_current, problem, status) => ({
      ...before,
      problem,
      moreRefused: status === 400 || status === 401 || status === 403 || status === 404,
    }));
    // The button goes once everyone found has been checked, so focus moves to the line saying so.
    if (shown.remaining === 0 || shown.moreRefused) summary.current?.focus();
  }

  return (
    <>
      <form role="search" onSubmit={submit} className="mt-10 max-w-2xl">
        <label htmlFor="query" className="text-sm font-medium">
          Your search
        </label>
        <div className="mt-2 flex gap-2">
          <input
            id="query"
            name="query"
            required
            maxLength={MAX_QUERY_LENGTH}
            autoComplete="off"
            aria-describedby="live-search-note"
            placeholder="Who are you looking for?"
            className="min-w-0 flex-1 rounded-md border px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary"
          />
          <button
            type="submit"
            aria-disabled={search?.running != null}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-disabled:opacity-60"
          >
            Search
          </button>
        </div>
        <p id="live-search-note" className="mt-2 text-sm text-muted-foreground">
          Live searches are logged: the search, when it ran, how long it took, what it cost and which invite link ran it, and when
          the link was opened. This link allows {dailySearches} searches a day, counted from midnight UTC. Each Show more counts as
          one, and a search that fails on the site&apos;s side does not count.
        </p>
      </form>
      {search && <LiveResult search={search} onMore={showMore} summary={summary} />}
    </>
  );
}

export function LiveResult({ search, onMore, summary }: { search: Search; onMore: () => void; summary: RefObject<HTMLParagraphElement | null> }) {
  const { criteria, checks, done, running, remaining } = search;
  const people = search.people ?? [];
  // While checks arrive the people being checked keep the order they were sent to the check in,
  // and each fills in as its check ends. Once their search or page ends they are merged into the
  // final ranking: those who pass every must-have first, then the rest, each in the ranking's order.
  const passes = (person: ShownPerson) => checks[person.personId]?.passesMustHaves === true;
  const inRanking = people.slice(0, search.merged);
  // Only a finished ranking is divided: while more people are being checked, who passes is not known.
  const firstMiss = done && running === null && criteria?.some((criterion) => criterion.mustHave) ? inRanking.filter(passes).length : -1;
  const unchecked = inRanking.some((person) => checks[person.personId]?.outcome !== "checked");
  const rows = [...inRanking.filter(passes), ...inRanking.filter((person) => !passes(person)), ...people.slice(search.merged)];
  return (
    <article aria-labelledby="live-sentence" className="mt-12 wrap-break-word">
      <h2 id="live-sentence" className="text-2xl font-semibold tracking-tight text-balance">
        “{search.query}”
      </h2>
      {/* Announces each stage once, not every row as it changes. */}
      <p role="status" className="mt-2 text-sm text-muted-foreground">
        {stageWords(search)}
      </p>
      {search.problem && (
        <p role="alert" className="mt-4 rounded-md border border-destructive/40 p-3 text-sm">
          {search.problem}
        </p>
      )}
      {criteria && (
        <Part title="What the search understood">
          <CriteriaChips criteria={criteria} />
        </Part>
      )}
      {criteria && search.people && (
        <Part title={done ? "Who it found" : "People to check"}>
          {people.length === 0 ? (
            <p className="text-muted-foreground">The search found nobody to check.</p>
          ) : (
            <>
              {done && <Summary criteria={criteria} checks={checks} inRanking={inRanking} remaining={remaining} summary={summary} />}
              <ol id="live-people" className="mt-6 border-t">
                {rows.map((person, i) => (
                  <Fragment key={person.personId}>
                    {i === firstMiss && <MissesDivider unchecked={unchecked} />}
                    <PersonRow criteria={criteria} rank={i + 1} person={person} result={checks[person.personId] ?? null} />
                  </Fragment>
                ))}
              </ol>
              {done && remaining > 0 && !search.moreRefused && (
                <div className="mt-6 flex flex-col items-start gap-2">
                  <button
                    type="button"
                    onClick={onMore}
                    aria-disabled={running !== null}
                    aria-describedby="live-more-note"
                    className="rounded-md border px-4 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-disabled:opacity-60"
                  >
                    {running === "more" ? "Checking more people…" : "Show more"}
                  </button>
                  <p id="live-more-note" className="text-sm text-muted-foreground">
                    Each click checks the next {Math.min(REVIEWS.fixed.pageSize, remaining)} people found and uses one of this link&apos;s
                    searches for today.
                  </p>
                </div>
              )}
            </>
          )}
        </Part>
      )}
      {done && (
        <Part title="Time and cost">
          <SearchCost latencyMs={done.latencyMs} usage={done.usage} />
        </Part>
      )}
    </article>
  );
}

// How many people were sent to the check and how many pass, and whether more matches are likely,
// by the benchmark's own stopping rule over the ranking's order.
function Summary({
  criteria,
  checks,
  inRanking,
  remaining,
  summary,
}: {
  criteria: Criterion[];
  checks: Record<number, LiveCheck>;
  inRanking: ShownPerson[];
  remaining: number;
  summary: RefObject<HTMLParagraphElement | null>;
}) {
  const found = inRanking.length + remaining;
  const noAnswer = inRanking.filter((person) => checks[person.personId]?.outcome !== "checked").length;
  const passing = inRanking.filter((person) => checks[person.personId]?.passesMustHaves === true).length;
  const stopAfter = REVIEWS.adaptive.pageSize * REVIEWS.adaptive.emptyPages;
  const unlikely = reviewDone(
    REVIEWS.adaptive,
    criteria,
    inRanking.flatMap((person) => checks[person.personId] ?? []),
  );
  return (
    <p id="live-summary" ref={summary} tabIndex={-1} className="text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary">
      Sent {inRanking.length} of {found === 1 ? "the 1 person" : `the ${found} people`} found to the AI check.
      {noAnswer > 0 && ` ${noAnswer} got no answer.`}{" "}
      {criteria.some((criterion) => criterion.mustHave)
        ? `${passing} ${passing === 1 ? "meets" : "meet"} every requirement.`
        : "The search has no requirements."}
      {remaining === 0
        ? " Everyone the search found has been checked."
        : unlikely && ` None of the last ${stopAfter} people the AI check answered for meets every requirement, so more matches are unlikely.`}
    </p>
  );
}

function stageWords({ running, criteria, people, merged, done, lastPage }: Search): string {
  if (running === "more") {
    const checking = (people?.length ?? 0) - merged;
    return checking === 0 ? "Finding the next people to check…" : `Checking ${checking === 1 ? "1 more person" : `${checking} more people`} against the criteria…`;
  }
  if (lastPage) {
    const costUsd = lastPage.usage.reduce((sum, call) => sum + call.costUsd, 0);
    const checked = lastPage.people === 1 ? "1 more person" : `${lastPage.people} more people`;
    return `Checked ${checked} in ${formatLatency(lastPage.latencyMs)} for ${formatUsd(costUsd)} and added them to the list.`;
  }
  if (done) {
    const costUsd = done.usage.reduce((sum, call) => sum + call.costUsd, 0);
    return `Done in ${formatLatency(done.latencyMs)} for ${formatUsd(costUsd)}. Every check has ended, and the list below is now in order: those who meet every requirement first.`;
  }
  if (!running) return criteria ? "The search stopped." : "The search did not run.";
  if (people) return `${people.length === 1 ? "1 person" : `${people.length} people`} to check. Checking each against the criteria…`;
  if (criteria) return "Split the search into criteria. Finding people…";
  return "Splitting the search into criteria…";
}
