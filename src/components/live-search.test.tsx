import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShownPerson } from "@/lib/examples";
import type { Criterion } from "@/lib/funnel-criteria";
import type { LiveCheck } from "@/lib/live-search";
import { LiveResult, type Search } from "./live-search";

const criteria: Criterion[] = [{ kind: "structured", field: "industry", value: ["fintech"], mustHave: true }];

const person = (personId: number): ShownPerson => ({
  personId,
  name: `Person ${personId}`,
  headline: `VP at Company ${personId}`,
  parts: [{ id: "profile", evidence: { kind: "profile" }, heading: "the CRM's profile", text: `VP at Company ${personId}` }],
});

const check = (personId: number, outcome: "passes" | "fails" | "not judged"): LiveCheck =>
  outcome === "not judged"
    ? { personId, outcome: "failed", problem: "no answer: fetch failed", results: [], passesMustHaves: false }
    : {
        personId,
        outcome: "checked",
        problem: null,
        results: [{ pass: outcome === "passes", quote: null, source: null, partId: null, unproven: false }],
        passesMustHaves: outcome === "passes",
      };

// A search that ended, its first people checked as given, in the ranking's order, with remaining
// people of its ranking not yet checked.
function finished(checks: LiveCheck[], remaining: number, rest: Partial<Search> = {}): Search {
  return {
    query: "fintech engineering leaders",
    running: null,
    criteria,
    people: checks.map((entry) => person(entry.personId)),
    merged: checks.length,
    checks: Object.fromEntries(checks.map((entry) => [entry.personId, entry])),
    done: {
      stage: "done",
      detail: { criteria, lanes: { structured: [], notes: [] }, checked: [] },
      latencyMs: 12_000,
      usage: [],
      searchId: 7,
      remaining,
    },
    remaining,
    lastPage: null,
    problem: null,
    moreRefused: false,
    ...rest,
  };
}

const render = (search: Search) => renderToStaticMarkup(<LiveResult search={search} onMore={() => {}} summary={createRef()} />);

// The text a screen reader reads, with the tags left out.
const text = (html: string) =>
  html
    .replace(/<span aria-hidden="true"[^>]*>[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

// The people's names in the order the page lists them.
const order = (html: string) => [...html.matchAll(/Person (\d+)/g)].map((match) => Number(match[1])).filter((id, i, all) => all.indexOf(id) === i);

describe("live search's result", () => {
  it("says above the list how many of the people found were sent to the check and how many meet every must-have, and offers Show more below it", () => {
    const html = render(finished([check(1, "fails"), check(2, "passes"), check(3, "not judged")], 10));

    expect(text(html)).toContain("Sent 3 of the 13 people found to the AI check. 1 got no answer. 1 meets every requirement.");
    expect(html).toMatch(/<button type="button" aria-disabled="false" aria-describedby="live-more-note"[^>]*>Show more<\/button>/);
    expect(text(html)).toContain("Each click checks the next 10 people found and uses one of this link's searches for today.");
    expect(html.indexOf("live-summary")).toBeLessThan(html.indexOf("live-people"));
    expect(html.indexOf("live-people")).toBeLessThan(html.indexOf(">Show more<"));
    expect(order(html)).toEqual([2, 1, 3]);
  });

  it("shows a page being checked below the ranking, busy, then merges it in, those who pass first, each in the ranking's order", () => {
    const before = finished([check(1, "fails"), check(2, "passes")], 30);
    const checking: Search = {
      ...before,
      running: "more",
      people: [...(before.people ?? []), person(3), person(4)],
      checks: { ...before.checks, 4: check(4, "passes") },
    };
    const merged: Search = { ...checking, running: null, merged: 4, remaining: 28, checks: { ...checking.checks, 3: check(3, "fails") } };

    const busy = render(checking);
    const after = render({ ...merged, lastPage: { stage: "more", latencyMs: 6_000, usage: [], remaining: 28, people: 2 } });

    expect(order(busy)).toEqual([2, 1, 3, 4]);
    expect(busy).toMatch(/aria-disabled="true"[^>]*>Checking more people…<\/button>/);
    expect(text(busy)).toContain("Checking 2 more people against the criteria…");
    expect(text(busy)).toContain("Sent 2 of the 32 people found to the AI check.");
    expect(order(after)).toEqual([2, 4, 1, 3]);
    expect(text(after)).toContain("Checked 2 more people in 6.0 s for $0 and added them to the list.");
    expect(text(after)).toContain("Sent 4 of the 32 people found to the AI check. 2 meet every requirement.");
    expect(text(after)).toContain("Each click checks the next 28 people found");
  });

  it("divides a finished ranking where those who meet every must-have end, but not while more people are being checked", () => {
    const ranking = finished([check(1, "fails"), check(2, "passes")], 30);
    const divider = "The people below miss at least one requirement.";

    expect(text(render(ranking))).toMatch(new RegExp(`Person 2.*${divider}.*Person 1`));
    expect(text(render({ ...ranking, running: "more" }))).not.toContain(divider);
    expect(text(render(finished([check(1, "passes")], 30)))).not.toContain(divider);
  });

  it("says more matches are unlikely once the last 40 people judged miss a must-have, a person not judged counting neither way, and still offers Show more", () => {
    const fails = (from: number, count: number) => Array.from({ length: count }, (_, i) => check(from + i, "fails"));
    const unlikely = "so more matches are unlikely";

    const almost = render(finished([check(1, "passes"), ...fails(2, 39), check(100, "not judged")], 50));
    const reached = render(finished([check(1, "passes"), ...fails(2, 39), check(100, "not judged"), check(101, "fails")], 50));

    expect(text(almost)).not.toContain(unlikely);
    expect(text(reached)).toContain("None of the last 40 people the AI check answered for meets every requirement, so more matches are unlikely.");
    expect(reached).toContain(">Show more</button>");
  });

  it("says everyone found has been checked at the end of the ranking, with no Show more", () => {
    const html = render(finished([check(1, "passes"), check(2, "fails")], 0));

    expect(text(html)).toContain("Sent 2 of the 2 people found to the AI check. 1 meets every requirement. Everyone the search found has been checked.");
    expect(html).not.toContain("Show more</button>");
  });

  it("keeps what is shown when Show more fails, offering it again unless the link or the search no longer works", () => {
    const shown = finished([check(1, "passes")], 20);

    const failed = render({ ...shown, problem: "The search took too long, so it was stopped." });
    const refused = render({ ...shown, problem: "This link does not work. Ask the sender for a new one.", moreRefused: true });

    expect(failed).toMatch(/role="alert"[^>]*>The search took too long, so it was stopped.<\/p>/);
    expect(failed).toContain(">Show more</button>");
    expect(order(failed)).toEqual([1]);
    expect(refused).toContain("This link does not work.");
    expect(refused).not.toContain("Show more</button>");
    expect(order(refused)).toEqual([1]);
  });
});
