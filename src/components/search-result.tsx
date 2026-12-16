import type { ReactNode } from "react";
import type { ShownPerson } from "@/lib/examples";
import { formatDate, formatLatency, formatUsd } from "@/lib/format";
import type { Criterion, CriterionField } from "@/lib/funnel-criteria";
import { matchQuote } from "@/lib/quote";
import type { CheckedPerson, CriterionResult, EvidenceSource } from "@/lib/search-detail";
import type { ProviderCall } from "@/lib/spend";

// How a search result is drawn, from its data alone. Besides types, it imports only modules that
// import nothing, so these components can be drawn on the server or in the browser. Each part sits
// under a third-level heading.

const FIELD_NAMES: Record<CriterionField, string> = {
  years: "Years",
  function: "Function",
  level: "Level",
  industry: "Industry",
  funding_stage: "Funding stage",
  ownership: "Ownership",
  revenue: "Revenue",
  headcount: "Head count",
  headquarters: "Headquarters",
  relocation: "Would move to",
  availability: "Availability",
  pay: "Pay",
  next_role: "Wants next",
  past_search: "Past search with us",
  other: "Other",
};

// A years value is "current" or a range such as "2019-2022".
const valueWords = (criterion: Criterion) =>
  criterion.value
    .map((value) => (criterion.field !== "years" ? value : value === "current" ? "now" : value.replace("-", " to ")))
    .join(" or ");

function sourceWords(source: EvidenceSource): string {
  switch (source.kind) {
    case "profile":
      return "Profile";
    case "note":
      return `Note, ${formatDate(source.date)}`;
    case "past_search":
      return `Past search, ${source.year}`;
    case "company":
      return `Company record: ${source.name}`;
  }
}

export function CriteriaChips({ criteria }: { criteria: Criterion[] }) {
  const groups = [
    { title: "Must have", criteria: criteria.filter((criterion) => criterion.mustHave) },
    { title: "Preferences", criteria: criteria.filter((criterion) => !criterion.mustHave) },
  ].filter((group) => group.criteria.length > 0);
  return (
    <div className="space-y-4 wrap-break-word">
      {groups.map((group) => (
        <div key={group.title}>
          <h4 className="text-sm font-medium text-muted-foreground">{group.title}</h4>
          <ul className="mt-2 flex flex-wrap gap-2">
            {group.criteria.map((criterion, i) => (
              <li key={i} className="max-w-full rounded-full border px-3 py-1 text-sm">
                <span className="text-muted-foreground">{FIELD_NAMES[criterion.field]}</span>{" "}
                <span className="font-medium">{valueWords(criterion)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

// The people shown, in ranking order, one row each, with the first opened. checked is everyone
// sent to the criteria check; people are those shown, with their records.
export function RankedPeople({ criteria, checked, people }: { criteria: Criterion[]; checked: CheckedPerson[]; people: ShownPerson[] }) {
  if (checked.length === 0) return <p className="text-muted-foreground">The search found nobody to check.</p>;
  const unchecked = checked.filter((person) => person.outcome !== "checked").length;
  const passing = checked.filter((person) => person.passesMustHaves).length;
  return (
    <>
      <p className="text-muted-foreground">
        {checked.length === 1 ? "1 person was" : `${checked.length} people were`} sent to the criteria check
        {unchecked > 0 && `, and ${unchecked} of them could not be checked`}.{" "}
        {criteria.some((criterion) => criterion.mustHave)
          ? `${passing} ${passing === 1 ? "meets" : "meet"} every must-have.`
          : "The search has no must-haves."}
        {people.length < checked.length && ` The first ${people.length} are shown.`}
      </p>
      <ol className="mt-6 border-t">
        {people.map((person, i) => {
          const result = checked.find((entry) => entry.personId === person.personId);
          if (!result) throw new Error(`Person ${person.personId} is shown but was not checked`);
          return <PersonRow key={person.personId} criteria={criteria} rank={result.rank} person={person} result={result} open={i === 0} />;
        })}
      </ol>
    </>
  );
}

// One person in a ranking: a compact row with a mark per criterion, which opens to the quotes and
// the full record. result is null while the criteria check has not answered about the person.
export function PersonRow({
  criteria,
  rank,
  person,
  result,
  open = false,
}: {
  criteria: Criterion[];
  rank: number;
  person: ShownPerson;
  result: CheckedPerson | null;
  open?: boolean;
}) {
  const status =
    result === null
      ? "Checking"
      : result.outcome !== "checked"
        ? "Could not be checked"
        : !criteria.some((criterion) => criterion.mustHave)
          ? null
          : result.passesMustHaves
            ? "Meets every must-have"
            : "Misses a must-have";
  return (
    <li className="border-b wrap-break-word">
      <details open={open} className="group">
        <summary className="flex cursor-pointer list-none gap-3 py-4 [&::-webkit-details-marker]:hidden">
          <span className="w-6 shrink-0 text-sm text-muted-foreground tabular-nums">{rank}</span>
          <span className="min-w-0 flex-1">
            <span className="font-semibold">{person.name}</span>{" "}
            <span className="text-sm text-muted-foreground">{person.headline}</span>
            <span className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
              {status && (
                <span className={`mr-1 font-medium ${result?.passesMustHaves ? "text-primary" : "text-muted-foreground"}`}>
                  {status}
                </span>
              )}
              {(result === null || result.outcome === "checked") &&
                criteria.map((criterion, i) => {
                  const answer = result === null ? null : result.results[i];
                  if (answer === undefined) throw new Error(`Person ${person.personId} has no result for criterion ${i + 1}`);
                  const mark = answer === null ? "…" : answer.pass ? "✓" : "✗";
                  const verdict = answer === null ? "checking" : answer.pass ? "meets" : "does not meet";
                  return (
                    <span key={i} className={`rounded-full border px-2 py-0.5 ${answer?.pass ? "border-primary/40 text-primary" : "text-muted-foreground"}`}>
                      <span aria-hidden="true">
                        {mark} {FIELD_NAMES[criterion.field]}
                      </span>
                      <span className="sr-only">
                        {FIELD_NAMES[criterion.field]} {valueWords(criterion)}: {verdict}.
                      </span>
                    </span>
                  );
                })}
            </span>
          </span>
          <span aria-hidden="true" className="text-muted-foreground transition-transform group-open:rotate-90">
            ›
          </span>
        </summary>
        <div className="pb-6 sm:pl-9">
          {result === null ? (
            <p className="text-sm text-muted-foreground">The criteria check has not answered about this person yet.</p>
          ) : result.outcome === "checked" ? (
            <ul className="space-y-3">
              {criteria.map((criterion, i) => {
                const answer = result.results[i];
                if (!answer) throw new Error(`Person ${person.personId} has no result for criterion ${i + 1}`);
                return <CriterionLine key={i} criterion={criterion} answer={answer} />;
              })}
            </ul>
          ) : (
            <p className="text-sm leading-6">{result.problem ?? "The criteria check gave no answer for this person."}</p>
          )}
          <PersonRecord person={person} results={result?.results ?? []} />
        </div>
      </details>
    </li>
  );
}

function CriterionLine({ criterion, answer }: { criterion: Criterion; answer: CriterionResult }) {
  return (
    <li className="grid gap-1 text-sm sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4">
      <span className={answer.pass ? "font-medium text-primary" : "font-medium text-muted-foreground"}>
        <span aria-hidden="true">{answer.pass ? "✓ " : "✗ "}</span>
        {answer.pass ? "Meets" : "Does not meet"}
      </span>
      <div className="min-w-0">
        <p>
          <span className="text-muted-foreground">{FIELD_NAMES[criterion.field]}</span> {valueWords(criterion)}
          {!criterion.mustHave && <span className="text-muted-foreground"> (preference)</span>}
        </p>
        <Evidence answer={answer} />
      </div>
    </li>
  );
}

// A quote is evidence only when code found it in the record. Otherwise it is never shown.
function Evidence({ answer }: { answer: CriterionResult }) {
  if (answer.quote !== null && answer.source !== null) {
    return (
      <figure className="mt-1">
        <blockquote className="border-l-2 border-primary/40 pl-3">“{answer.quote}”</blockquote>
        <figcaption className="mt-1 pl-3 text-xs text-muted-foreground">{sourceWords(answer.source)}</figcaption>
      </figure>
    );
  }
  return (
    <p className="mt-1 text-muted-foreground">
      {answer.unproven
        ? "The model quoted words that are not in the record, so this counts as not met."
        : answer.quote === null
          ? "The check quoted nothing."
          : "The check quoted words that are not in the record."}
    </p>
  );
}

// The person's whole visible record, each part under where it comes from, with the quotes that
// were found in it marked.
function PersonRecord({ person, results }: { person: ShownPerson; results: CriterionResult[] }) {
  const marks = quoteMarks(person, results);
  return (
    <section aria-labelledby={`record-${person.personId}`} className="mt-4 space-y-4 rounded-md bg-muted/60 p-4">
      <h4 id={`record-${person.personId}`} className="text-sm font-medium">
        Full record<span className="sr-only"> of {person.name}</span>
      </h4>
      {person.parts.map((part) => (
        <div key={part.id}>
          <h5 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{sourceWords(part.evidence)}</h5>
          <p className="mt-1 text-sm leading-6 whitespace-pre-line">{withMarks(part.text, marks.get(part.id) ?? [])}</p>
        </div>
      ))}
    </section>
  );
}

type Range = { start: number; end: number };

// Where each found quote sits in the record, by part id: the part the quote's source names is
// searched first, as the criteria check does.
function quoteMarks(person: ShownPerson, results: CriterionResult[]): Map<string, Range[]> {
  const marks = new Map<string, Range[]>();
  for (const { quote, source } of results) {
    if (quote === null || source === null) continue;
    const cited = person.parts.find((part) => JSON.stringify(part.evidence) === JSON.stringify(source));
    const match = matchQuote(quote, person.parts, cited?.id ?? "");
    if (match) marks.set(match.partId, [...(marks.get(match.partId) ?? []), { start: match.start, end: match.end }]);
  }
  return marks;
}

// The text with each range in a mark. Overlapping ranges, from two quotes that share words, are
// marked as one.
function withMarks(text: string, ranges: Range[]): ReactNode[] {
  const merged: Range[] = [];
  for (const range of ranges.toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  const pieces: ReactNode[] = [];
  let at = 0;
  for (const range of merged) {
    pieces.push(text.slice(at, range.start));
    pieces.push(
      <mark key={range.start} className="rounded-sm bg-primary/15 px-0.5 text-foreground">
        {text.slice(range.start, range.end)}
      </mark>,
    );
    at = range.end;
  }
  pieces.push(text.slice(at));
  return pieces;
}

export function SearchCost({ latencyMs, usage }: { latencyMs: number; usage: ProviderCall[] }) {
  const costUsd = usage.reduce((sum, call) => sum + call.costUsd, 0);
  const models = [...new Set(usage.map((call) => call.model))];
  return (
    <>
      <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
        <div>
          <dt className="text-muted-foreground">Time</dt>
          <dd className="font-medium tabular-nums">{formatLatency(latencyMs)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Cost</dt>
          <dd className="font-medium tabular-nums">{formatUsd(costUsd)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Models called</dt>
          <dd className="font-medium">{models.join(", ")}</dd>
        </div>
      </dl>
      <p className="mt-4 text-sm text-muted-foreground">
        The time leaves out waiting on providers&apos; rate limits and recording what each call cost.
      </p>
    </>
  );
}
