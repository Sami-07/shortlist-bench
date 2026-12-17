import type { ReactNode } from "react";
import { EvidenceQuote } from "@/components/evidence-quote";
import { RunFigures } from "@/components/results-view";
import type { StoredExample } from "@/lib/examples";
import { formatPercent, type Comparison, type ResultsView as View } from "@/lib/results";

// The example the page walks through: its answer sits only in a recruiter's note.
const EXAMPLE_BRIEF = "D3";

// The home page's body, from the published run and the stored examples. A block whose data the
// run does not hold is left out. Nothing here reads the run's written findings.
export function HomeView({ view, examples }: { view: View; examples: StoredExample[] }) {
  const hybrid = view.pipelines.find((pipeline) => pipeline.pipeline === "hybrid");
  const funnel = view.pipelines.find((pipeline) => pipeline.pipeline === "funnel");
  const checked = view.pipelines.find((pipeline) => pipeline.pipeline === "full_funnel_haiku");
  const searches = `${view.briefs.length} ${view.set === "test" ? "test" : "practice"} searches`;
  const criteria = view.comparisons.find((one) => one.id === "criteria");
  const wins = criteria && "differences" in criteria ? criteria.differences.filter((one) => one.difference > 0).length : null;
  const check = verdict(view, "check");
  const criteriaVerdict = verdict(view, "criteria");
  const depthVerdict = verdict(view, "depth");
  const wrong = view.accepted?.pipeline === "full_funnel_haiku" ? view.accepted.totals : null;
  const readOnTop = view.reviewDepth?.adaptive?.rPrecision ?? null;
  const firstFiftyTop = view.reviewDepth?.fixed?.rPrecision ?? null;
  return (
    <>
      <RunFigures view={view} />

      <Section title="What this is">
        <p>
          A synthetic executive search firm of {view.firmPeople.toLocaleString("en-US")} people, with profiles,
          recruiters&apos; notes and past searches. The facts about each person were written first and the records from
          them, so who truly fits every search is known and every miss can be counted.
        </p>
      </Section>

      <ExampleSearch examples={examples} />

      {hybrid && funnel && (
        <Section title="The main result">
          <p>Share of the right people found in the first 100 results, over the {searches}.</p>
          <div className="mt-6 max-w-2xl space-y-6">
            {[
              { pipeline: hybrid, meaning: "keyword and meaning search together", bar: "bg-muted-foreground" },
              { pipeline: funnel, meaning: "splits the sentence into criteria, then searches jobs and notes", bar: "bg-primary" },
            ].map(({ pipeline, meaning, bar }) => (
              <div key={pipeline.pipeline}>
                <div className="flex items-baseline justify-between gap-4">
                  <p>
                    <span className="font-medium text-foreground">{pipeline.label}</span>
                    <span className="block text-sm">{meaning}</span>
                  </p>
                  <p className="text-3xl font-semibold tracking-tight text-foreground tabular-nums">
                    {formatPercent(pipeline.recallAt100)}
                  </p>
                </div>
                <div aria-hidden="true" className="mt-2 h-3 rounded-full bg-muted">
                  <div className={`h-3 rounded-full ${bar}`} style={{ width: `${pipeline.recallAt100 * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section title="What we found">
        <ul className="space-y-4">
          {hybrid && funnel && (
            <Point status={criteriaVerdict}>
              Splitting the search into criteria found {formatPercent(funnel.recallAt100)} of the right people, against{" "}
              {formatPercent(hybrid.recallAt100)} for hybrid search
              {wins !== null && `, and did better on ${wins} of the ${view.briefs.length} searches`}.
            </Point>
          )}
          {funnel && checked && (
            <Point status={null}>
              An AI check of each person, with an exact quote as proof, made the first 10 results{" "}
              {formatPercent(checked.precisionAt10)} right, up from {formatPercent(funnel.precisionAt10)}
              {checked.medianLatencyMs !== null && `, at about ${Math.round(checked.medianLatencyMs / 1000)} seconds a search`}. This
              was not one of the four planned comparisons, so it is a strong sign, not proof.
              {check === "unclear" && " Whether it also finds more of the right people is too close to call."}
              {check === "clear" && " It also finds more of the right people, and that is unlikely to be luck."}
            </Point>
          )}
          {/* The cause rests on the reasons written after reading this run's wrong matches. */}
          {wrong && wrong.acceptedWrongly > 0 && (
            <Point status={null}>
              {typeof wrong.averageRightShare === "number" &&
                `In an average search, ${formatPercent(wrong.averageRightShare)} of the people it accepted were right. `}
              Counting everyone from all {wrong.searches} searches together, it was{" "}
              {formatPercent(1 - wrong.acceptedWrongly / wrong.accepted)}. One search pulled that down, &ldquo;ran marketing
              at a healthtech company&rdquo;: it also accepted marketing directors, while our answer list counts only VPs
              and above. A next step is to ask the recruiter which they mean before searching.
            </Point>
          )}
          {depthVerdict && (
            <Point status={depthVerdict}>
              Reading until people stop fitting, instead of only the first 50, put more of the right people at the top
              {readOnTop !== null &&
                firstFiftyTop !== null &&
                `: ${formatPercent(readOnTop)} against ${formatPercent(firstFiftyTop)}`}
              .
            </Point>
          )}
          {/* This rests on the findings written after reading this run's misses. */}
          {view.findings && (
            <Point status={null}>
              Most misses came from how the sentence was understood, not from the AI check: &ldquo;product directors who
              were at a cybersecurity company&rdquo; can mean directors now or then.
            </Point>
          )}
        </ul>
        {(criteriaVerdict || depthVerdict) && (
          <p className="mt-4 text-sm">
            Unlikely to be luck: the gap holds across the {searches}. Too close to call: the gap could be luck.
          </p>
        )}
      </Section>

      <Section title="Limits">
        <p>
          The data is synthetic, so which method wins matters more than the exact scores. One person built both the firm
          and criteria search, and tuned criteria search more than the other methods. The next step is replaying a real
          firm&apos;s past searches.
        </p>
      </Section>
    </>
  );
}

// How one of the planned comparisons came out for its first side: a clear gain, a gap that could
// be chance, or null when the run made no range for it, or it came out clear the other way, so a
// claim of a gain would be wrong.
function verdict(view: View, id: Comparison["id"]): "clear" | "unclear" | null {
  const comparison = view.comparisons.find((one) => one.id === id);
  if (!comparison || "missing" in comparison || comparison.interval === null) return null;
  if (!comparison.interval.settled) return "unclear";
  return comparison.meanDifference > 0 ? "clear" : null;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-14 max-w-2xl leading-7 text-muted-foreground">
      <h2 className="mb-3 text-xl font-semibold tracking-tight text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function Point({ status, children }: { status: "clear" | "unclear" | null; children: ReactNode }) {
  return (
    <li className="border-l-2 border-primary pl-4">
      {children}
      {status && (
        <span className={`ml-2 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${status === "clear" ? "border-primary/40 text-primary" : ""}`}>
          {status === "clear" ? "Unlikely to be luck" : "Too close to call"}
        </span>
      )}
    </li>
  );
}

// The first person the stored example found, what their profile shows, and the line of a
// recruiter's note that answers the search. Left out when the example, or that line, is missing.
function ExampleSearch({ examples }: { examples: StoredExample[] }) {
  const example = examples.find((one) => one.briefId === EXAMPLE_BRIEF);
  const person = example?.people[0];
  if (!example || !person) return null;
  const criterion = example.detail.criteria.findIndex((one) => one.field === "relocation");
  const answer = example.detail.checked.find((one) => one.personId === person.personId)?.results[criterion];
  if (!answer?.pass || answer.quote === null || answer.source?.kind !== "note") return null;
  // The profile's second line gives the person's city (src/lib/firm.ts writes it).
  const city = person.parts.find((part) => part.evidence.kind === "profile")?.text.match(/^Location: (.+)$/m)?.[1];
  return (
    <Section title="One example search">
      <p className="text-lg font-medium text-foreground">&ldquo;{example.sentence}&rdquo;</p>
      <p className="mt-2">The first person it returned was {person.name}.</p>
      <div className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
        <div className="rounded-lg border p-4">
          <p className="font-medium text-foreground">Their profile</p>
          <p className="mt-2">{person.headline}</p>
          {city && <p>{city}</p>}
          <p className="mt-2">Nothing here says they would move.</p>
        </div>
        <div className="rounded-lg border border-primary/40 p-4">
          <p className="mb-2 font-medium text-foreground">A recruiter&apos;s note</p>
          <div className="text-foreground">
            <EvidenceQuote text={answer.quote} source={answer.source} />
          </div>
        </div>
      </div>
      <p className="mt-4">The search found that line and quoted it.</p>
    </Section>
  );
}
