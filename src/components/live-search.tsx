"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { CriteriaChips, Part, PersonRow, SearchCost } from "@/components/search-result";
import type { ShownPerson } from "@/lib/examples";
import { formatLatency, formatUsd } from "@/lib/format";
import type { Criterion } from "@/lib/funnel-criteria";
import type { LiveCheck, LiveEvent } from "@/lib/live-search";

// The search box for a visitor whose access link unlocked live search. It sends the search to
// /api/search and draws each stage as the server streams it: the criteria, the people to check,
// each person's check as it ends, then the final ranking with its time and cost. Only types come
// from the server's modules.

type Done = Extract<LiveEvent, { stage: "done" }>;
type Search = {
  query: string;
  running: boolean;
  criteria: Criterion[] | null;
  people: ShownPerson[] | null;
  checks: Record<number, LiveCheck>;
  done: Done | null;
  problem: string | null;
};

// Kept in step with MAX_QUERY_LENGTH in src/lib/live-search.ts, which the server enforces.
const MAX_QUERY_LENGTH = 300;
const LOST = "The connection to the site was lost before the search finished. Try again in a minute.";
const UNREADABLE = "The site sent part of the search in a form this page could not read, so it stopped showing it. Try again in a minute.";

export function LiveSearch({ dailySearches }: { dailySearches: number }) {
  const [search, setSearch] = useState<Search | null>(null);
  // The running search, or null. A second submit while one runs is ignored, so the button stays
  // enabled and keeps keyboard focus.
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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current) return;
    const query = String(new FormData(event.currentTarget).get("query") ?? "");
    const stop = new AbortController();
    running.current = stop;
    let current: Search = { query, running: true, criteria: null, people: null, checks: {}, done: null, problem: null };
    const show = (next: Partial<Search>) => {
      current = { ...current, ...next };
      setSearch(current);
    };
    show({});
    try {
      const response = await fetch("/api/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query }),
        signal: stop.signal,
      });
      if (!response.ok || !response.body) {
        const refusal: unknown = await response.json().catch(() => null);
        const message = typeof refusal === "object" && refusal !== null && "message" in refusal ? String(refusal.message) : null;
        show({ running: false, problem: message ?? "The search could not start. Try again in a minute." });
        return;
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
            show({ running: false, problem: UNREADABLE });
            await lines.cancel();
            return;
          }
          if (event.stage === "criteria") show({ criteria: event.criteria });
          else if (event.stage === "people") show({ people: event.people });
          else if (event.stage === "check") show({ checks: { ...current.checks, [event.check.personId]: event.check } });
          else if (event.stage === "done") {
            const row = [...document.querySelectorAll("#live-people details[open]")].find((open) => open.getBoundingClientRect().bottom > 0);
            reading.current = row ? { row, top: row.getBoundingClientRect().top } : null;
            show({ done: event, running: false });
          }
          else show({ problem: event.message, running: false });
        }
      }
      if (current.running) show({ running: false, problem: LOST });
    } catch (error) {
      if (stop.signal.aborted) return;
      console.error("Live search failed in the browser:", error);
      show({ running: false, problem: LOST });
    } finally {
      running.current = null;
    }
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
            aria-disabled={search?.running === true}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-disabled:opacity-60"
          >
            Search
          </button>
        </div>
        <p id="live-search-note" className="mt-2 text-sm text-muted-foreground">
          Live searches are logged: the search, when it ran, how long it took, what it cost and which invite link ran it, and when
          the link was opened. This link allows {dailySearches} searches a day, counted from midnight UTC; a search that fails on
          the site&apos;s side does not count.
        </p>
      </form>
      {search && <LiveResult search={search} />}
    </>
  );
}

function LiveResult({ search }: { search: Search }) {
  const { criteria, people, checks, done } = search;
  // While checks arrive the rows keep the order they were sent to the check in, and each fills in
  // as its check ends; once the search is done they take the final ranking's order.
  const rows = !people
    ? []
    : !done
      ? people.map((person) => ({ person, result: checks[person.personId] ?? null }))
      : done.detail.checked
          .toSorted((a, b) => a.rank - b.rank)
          .map((result) => {
            const person = people.find((candidate) => candidate.personId === result.personId);
            if (!person) throw new Error(`Person ${result.personId} is in the ranking but was not sent with the people found`);
            return { person, result };
          });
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
      {criteria && people && (
        <Part title={done ? "Who it found" : "People to check"}>
          {people.length === 0 ? (
            <p className="text-muted-foreground">The search found nobody to check.</p>
          ) : (
            <ol id="live-people" className="border-t">
              {rows.map(({ person, result }, i) => (
                <PersonRow key={person.personId} criteria={criteria} rank={i + 1} person={person} result={result} />
              ))}
            </ol>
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

function stageWords({ running, criteria, people, done }: Search): string {
  if (done) {
    const costUsd = done.usage.reduce((sum, call) => sum + call.costUsd, 0);
    return `Done in ${formatLatency(done.latencyMs)} for ${formatUsd(costUsd)}. Every check has ended, and the people below are now in the final ranking.`;
  }
  if (!running) return criteria ? "The search stopped." : "The search did not run.";
  if (people) return `${people.length === 1 ? "1 person" : `${people.length} people`} to check. Checking each against the criteria…`;
  if (criteria) return "Read the search into criteria. Finding people…";
  return "Reading the search into criteria…";
}
