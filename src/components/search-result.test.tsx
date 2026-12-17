import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShownPerson } from "@/lib/examples";
import type { Criterion } from "@/lib/funnel-criteria";
import type { CheckedPerson } from "@/lib/search-detail";
import { CriteriaChips, PersonRow, RankedPeople, SearchCost } from "./search-result";

const criteria: Criterion[] = [
  { kind: "structured", field: "level", value: ["VP", "SVP"], mustHave: true },
  { kind: "structured", field: "years", value: ["2019-2022"], mustHave: true },
  { kind: "semantic", field: "relocation", value: ["Singapore"], mustHave: false },
];

const person = (personId: number, name: string): ShownPerson => ({
  personId,
  name,
  headline: `VP Sales at Company ${personId}`,
  parts: [
    { id: "profile", evidence: { kind: "profile" }, heading: "the CRM's profile", text: `VP Sales at Company ${personId}\nLocation: Austin` },
    { id: "note 1", evidence: { kind: "note", date: "2025-03-02" }, heading: "a recruiter's note written on 2025-03-02", text: "Happy to move to Singapore." },
  ],
});

const checked = (personId: number, rank: number, rest: Partial<CheckedPerson>): CheckedPerson => ({
  personId,
  rank,
  outcome: "checked",
  problem: null,
  results: criteria.map(() => ({ pass: false, quote: null, source: null, partId: null, unproven: false })),
  passesMustHaves: false,
  ...rest,
});

// The text a screen reader reads: what is hidden from it is left out.
const text = (html: string) =>
  html
    .replace(/<span aria-hidden="true"[^>]*>[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

describe("the criteria chips", () => {
  it("put must-haves apart from preferences, in plain words", () => {
    const shown = text(renderToStaticMarkup(<CriteriaChips criteria={criteria} />));

    expect(shown).toContain("Requirements Level VP or SVP In the job 2019 to 2022 Preferences Would move to Singapore");
  });

  it("say a current seat is now", () => {
    const current: Criterion = { kind: "structured", field: "years", value: ["current"], mustHave: true };

    expect(text(renderToStaticMarkup(<CriteriaChips criteria={[current]} />))).toContain("In the job now");
  });
});

describe("the ranked people", () => {
  // Shows Amara Okafor (7) and Lars Jensen (9), when they were checked.
  const render = (people: CheckedPerson[]) => {
    const shown = [person(7, "Amara Okafor"), person(9, "Lars Jensen")].filter((one) => people.some((entry) => entry.personId === one.personId));
    return text(renderToStaticMarkup(<RankedPeople criteria={criteria} checked={people} people={shown} />));
  };

  it("show each person's pass or fail per criterion with the quote and where in the record it was found", () => {
    const shown = render([
      checked(7, 1, {
        passesMustHaves: true,
        results: [
          { pass: true, quote: "VP Sales", source: { kind: "profile" }, partId: "profile", unproven: false },
          { pass: true, quote: "2019 to 2022", source: { kind: "past_search", year: 2021 }, partId: "past search 1", unproven: false },
          { pass: true, quote: "Happy to move to Singapore.", source: { kind: "note", date: "2025-03-02" }, partId: "note 1", unproven: false },
        ],
      }),
      checked(9, 2, {
        results: [
          { pass: false, quote: null, source: null, partId: null, unproven: false },
          { pass: true, quote: "Kestrel Labs (fintech, Series B)", source: { kind: "company", name: "Kestrel Labs" }, partId: "company 1", unproven: false },
          { pass: false, quote: null, source: null, partId: null, unproven: false },
        ],
      }),
    ]);

    expect(shown).toContain("1 Amara Okafor VP Sales at Company 7 Meets every requirement");
    expect(shown).toContain("Meets Level VP or SVP “VP Sales” Profile");
    expect(shown).toContain("Meets In the job 2019 to 2022 “2019 to 2022” Past search, 2021");
    expect(shown).toContain("Meets Would move to Singapore (preference) “Happy to move to Singapore.” Note, 2 Mar 2025");
    expect(shown).toContain("2 Lars Jensen VP Sales at Company 9 Misses a requirement");
    expect(shown).toContain("Does not meet Level VP or SVP The AI check quoted nothing.");
    expect(shown).not.toContain("No evidence");
    expect(shown).toContain("“Kestrel Labs (fintech, Series B)” Company record: Kestrel Labs");
  });

  it("never show a quote that was not found in the record as evidence", () => {
    const shown = render([
      checked(7, 1, {
        results: [
          { pass: false, quote: "SVP Sales since 2019", source: null, partId: null, unproven: true },
          { pass: false, quote: "left in 2018", source: null, partId: null, unproven: false },
          { pass: false, quote: null, source: null, partId: null, unproven: false },
        ],
      }),
    ]);

    expect(shown).not.toContain("SVP Sales since 2019");
    expect(shown).not.toContain("left in 2018");
    expect(shown).toContain("Does not meet Level VP or SVP The AI quoted words that are not in the record, so this counts as not met");
    expect(shown).toContain("Does not meet In the job 2019 to 2022 The AI check quoted words that are not in the record.");
  });

  it("say plainly which people could not be checked, and why", () => {
    const shown = render([
      checked(7, 1, { outcome: "refused", problem: "The model declined to answer." }),
      checked(9, 2, { outcome: "cut_off", problem: "The reply reached its token limit." }),
    ]);

    expect(shown).toContain("Amara Okafor VP Sales at Company 7 Could not be checked The model declined to answer.");
    expect(shown).toContain("Lars Jensen VP Sales at Company 9 Could not be checked The reply reached its token limit.");
  });

  it("count the people sent to the check, those it could not check and those who meet every must-have", () => {
    expect(render([checked(7, 1, { passesMustHaves: true }), checked(9, 2, {}), checked(11, 3, {})])).toContain(
      "3 people were sent to the AI check. 1 meets every requirement. The first 2 are shown.",
    );
    expect(render([checked(7, 1, {}), checked(9, 2, { outcome: "failed", problem: "no answer" })])).toContain(
      "2 people were sent to the AI check, and 1 of them could not be checked. 0 meet every requirement.",
    );
  });

  it("say plainly when the search has no must-haves, and never that someone meets them all", () => {
    const preferences = criteria.map((criterion) => ({ ...criterion, mustHave: false }));
    const shown = text(
      renderToStaticMarkup(
        <RankedPeople criteria={preferences} checked={[checked(7, 1, { passesMustHaves: true })]} people={[person(7, "Amara Okafor")]} />,
      ),
    );

    expect(shown).toContain("1 person was sent to the AI check. The search has no requirements.");
    expect(shown).not.toContain("requirement.");
    expect(shown).not.toMatch(/Meets every|Misses a/);
  });

  it("show each person as one row with a mark per criterion, which opens to the quotes and the full record", () => {
    const html = renderToStaticMarkup(
      <RankedPeople
        criteria={criteria}
        checked={[
          checked(7, 1, {
            passesMustHaves: true,
            results: [
              { pass: true, quote: "VP Sales", source: { kind: "profile" }, partId: "profile", unproven: false },
              { pass: true, quote: "Location: Austin", source: { kind: "profile" }, partId: "profile", unproven: false },
              { pass: false, quote: null, source: null, partId: null, unproven: false },
            ],
          }),
          checked(9, 2, {}),
        ]}
        people={[person(7, "Amara Okafor"), person(9, "Lars Jensen")]}
      />,
    );
    const rows = html.split("<details").slice(1);

    expect(rows).toHaveLength(2);
    expect(text(rows[0] ?? "")).toContain(
      "1 Amara Okafor VP Sales at Company 7 Meets every requirement Level VP or SVP: meets. In the job 2019 to 2022: meets. Would move to Singapore: does not meet.",
    );
    expect(html).toContain("✓ Level");
    expect(html).toContain("✗ Would move to");
    expect(text(rows[0] ?? "")).toContain("Full record of Amara Okafor Profile VP Sales at Company 7 Location: Austin Note, 2 Mar 2025 Happy to move to Singapore.");
  });

  it("are divided where those who meet every must-have end", () => {
    const divider = "The people below miss at least one requirement";
    const passes = { passesMustHaves: true };
    const preferences = criteria.map((criterion) => ({ ...criterion, mustHave: false }));
    const noMustHaves = renderToStaticMarkup(<RankedPeople criteria={preferences} checked={[checked(7, 1, {})]} people={[person(7, "Amara Okafor")]} />);

    expect(render([checked(7, 1, passes), checked(9, 2, {})])).toMatch(new RegExp(`Amara Okafor.*${divider}\\..*Lars Jensen`));
    expect(render([checked(7, 1, {}), checked(9, 2, {})])).toMatch(new RegExp(`${divider}\\..*Amara Okafor`));
    expect(render([checked(7, 1, passes), checked(9, 2, { outcome: "failed", problem: "no answer" })])).toContain(`${divider} or could not be checked.`);
    expect(render([checked(7, 1, passes), checked(9, 2, passes)])).not.toContain(divider);
    expect(noMustHaves).not.toContain(divider);
  });

  it("open the first row and leave the rest closed", () => {
    const html = renderToStaticMarkup(
      <RankedPeople criteria={criteria} checked={[checked(7, 1, {}), checked(9, 2, {})]} people={[person(7, "Amara Okafor"), person(9, "Lars Jensen")]} />,
    );

    expect([...html.matchAll(/<details([^>]*)>/g)].map((match) => match[1]?.includes("open"))).toEqual([true, false]);
  });
});

describe("a row the criteria check has not answered about yet", () => {
  it("says it is being checked, marks every criterion as checking, and still opens to the record", () => {
    const shown = text(renderToStaticMarkup(<PersonRow criteria={criteria} rank={4} person={person(7, "Amara Okafor")} result={null} />));

    expect(shown).toContain(
      "4 Amara Okafor VP Sales at Company 7 Checking Level VP or SVP: checking. In the job 2019 to 2022: checking. Would move to Singapore: checking.",
    );
    expect(shown).toContain("The AI check has not answered about this person yet.");
    expect(shown).toContain("Full record of Amara Okafor Profile VP Sales at Company 7");
    expect(shown).not.toMatch(/Meets|Misses|does not meet/);
  });
});

describe("an opened record", () => {
  it("marks the quotes found in it, and no quote that was not found", () => {
    const html = renderToStaticMarkup(
      <RankedPeople
        criteria={criteria}
        checked={[
          checked(7, 1, {
            results: [
              { pass: true, quote: "VP Sales", source: { kind: "profile" }, partId: "profile", unproven: false },
              { pass: false, quote: "Location: Austin", source: null, partId: null, unproven: true },
              { pass: true, quote: "“move to  Singapore”", source: { kind: "note", date: "2025-03-02" }, partId: "note 1", unproven: false },
            ],
          }),
        ]}
        people={[person(7, "Amara Okafor")]}
      />,
    );
    const marked = [...html.matchAll(/<mark[^>]*>(.*?)<\/mark>/g)].map((match) => match[1]);

    expect(marked).toEqual(["VP Sales", "move to Singapore"]);
  });
});

describe("an opened record", () => {
  it("is named once for a screen reader", () => {
    const html = renderToStaticMarkup(<RankedPeople criteria={criteria} checked={[checked(7, 1, {})]} people={[person(7, "Amara Okafor")]} />);
    const labels = [...html.matchAll(/aria-label="([^"]*)"/g)].map((match) => match[1]);
    const spoken = [text(html), ...labels].join(" ");

    expect(spoken.match(/Full record of Amara Okafor/g)).toHaveLength(1);
  });
});

describe("a quote in an opened record", () => {
  it("is marked in the part the check found it in, even when another part has the same words or the same date", () => {
    const twoNotes: ShownPerson = {
      ...person(7, "Amara Okafor"),
      parts: [
        { id: "profile", evidence: { kind: "profile" }, heading: "the CRM's profile", text: "Open to Singapore roles." },
        { id: "note 1", evidence: { kind: "note", date: "2025-03-02" }, heading: "a recruiter's note written on 2025-03-02", text: "Open to Singapore roles." },
        { id: "note 2", evidence: { kind: "note", date: "2025-03-02" }, heading: "a call summary written on 2025-03-02", text: "Open to Singapore roles." },
      ],
    };
    const html = renderToStaticMarkup(
      <RankedPeople
        criteria={criteria}
        checked={[
          checked(7, 1, {
            results: [
              { pass: false, quote: null, source: null, partId: null, unproven: false },
              { pass: false, quote: null, source: null, partId: null, unproven: false },
              { pass: true, quote: "Open to Singapore", source: { kind: "note", date: "2025-03-02" }, partId: "note 2", unproven: false },
            ],
          }),
        ]}
        people={[twoNotes]}
      />,
    );
    const record = html.slice(html.indexOf("Full record"));

    expect([...record.matchAll(/<p[^>]*>(.*?)<\/p>/g)].map((match) => match[1]?.includes("<mark"))).toEqual([false, false, true]);
  });
});

describe("an opened record with two quotes that share words", () => {
  it("marks them as one stretch of the text, with nothing repeated or lost", () => {
    const html = renderToStaticMarkup(
      <RankedPeople
        criteria={criteria}
        checked={[
          checked(7, 1, {
            results: [
              { pass: true, quote: "VP Sales at Company", source: { kind: "profile" }, partId: "profile", unproven: false },
              { pass: true, quote: "Company 7\nLocation", source: { kind: "profile" }, partId: "profile", unproven: false },
              { pass: false, quote: null, source: null, partId: null, unproven: false },
            ],
          }),
        ]}
        people={[person(7, "Amara Okafor")]}
      />,
    );
    const marked = [...html.matchAll(/<mark[^>]*>([^<]*)<\/mark>/g)].map((match) => match[1]);

    expect(marked).toEqual(["VP Sales at Company 7\nLocation"]);
    expect(html).toMatch(/<mark[^>]*>VP Sales at Company 7\nLocation<\/mark>: Austin</);
  });
});

describe("the search's time and cost", () => {
  it("show how long it took, what it cost and the models it called", () => {
    const shown = text(
      renderToStaticMarkup(
        <SearchCost
          latencyMs={4_230}
          usage={[
            { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 1, outputTokens: 1, costUsd: 0.004, latencyMs: 1, excludedMs: 0 },
            { provider: "voyage", model: "voyage-4", inputTokens: 1, outputTokens: 0, costUsd: 0.0002, latencyMs: 1, excludedMs: 0 },
            { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 1, outputTokens: 1, costUsd: 0.006, latencyMs: 1, excludedMs: 0 },
          ]}
        />,
      ),
    );

    expect(shown).toContain("Time 4.2 s Cost $0.01 AI models used claude-haiku-5-5, voyage-4");
    expect(shown).toContain("The time leaves out waits for the AI companies' rate limits and for recording what each call cost.");
  });
});
