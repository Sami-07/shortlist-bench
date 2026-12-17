import type { ReactNode } from "react";
import { EvidenceQuote } from "@/components/evidence-quote";
import type { StoredExample } from "@/lib/examples";
import { formatPercent, type Comparison, type ResultsView as View } from "@/lib/results";

// The example the page walks through: its answer sits only in a recruiter's note.
const EXAMPLE_BRIEF = "D3";

// The TL;DR page's body, from the published run and the stored examples. A block whose data the
// run does not hold is left out.
export function TldrView({ view, examples }: { view: View; examples: StoredExample[] }) {
  const hybrid = view.pipelines.find((pipeline) => pipeline.pipeline === "hybrid");
  const funnel = view.pipelines.find((pipeline) => pipeline.pipeline === "funnel");
  const checked = view.pipelines.find((pipeline) => pipeline.pipeline === "full_funnel_haiku");
  const searches = `${view.briefs.length} ${view.set === "test" ? "test" : "practice"} searches`;
  const criteria = gain(view, "criteria");
  const check = gain(view, "check");
  const depth = gain(view, "depth");
  return (
    <>
      <Section title="What this is">
        <p>
          A made-up executive search firm of {view.firmPeople.toLocaleString("en-US")} people, with profiles,
          recruiters&apos; notes and past searches. The facts were written first and the records from them, so the
          right answer to every search is known and every miss can be counted.
        </p>
      </Section>

      <ExampleSearch examples={examples} />

      {hybrid && funnel && (
        <Section title="The main result">
          <p>Share of the right people found in the first 100 results, over the {searches}.</p>
          <div className="mt-6 max-w-2xl space-y-6">
            {[
              { pipeline: hybrid, meaning: "plain keyword plus meaning search", bar: "bg-muted-foreground" },
              { pipeline: funnel, meaning: "splits the sentence into criteria first", bar: "bg-primary" },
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
          {criteria && (
            <Point status={criteria}>Splitting the sentence into criteria helps most.</Point>
          )}
          {funnel && checked && (
            <Point status={null}>
              An AI check of each person, with an exact quote as proof, took the first 10 results from{" "}
              {formatPercent(funnel.precisionAt10)} right to {formatPercent(checked.precisionAt10)} right
              {checked.medianLatencyMs !== null && `, at about ${Math.round(checked.medianLatencyMs / 1000)} seconds a search`}. A strong
              sign, not proof: it was not a planned test.
              {check === "unsettled" && " Whether it also finds more of the right people is not settled."}
              {check === "settled" && " It also finds more of the right people, and that gain is settled."}
            </Point>
          )}
          {depth && (
            <Point status={depth}>Reading on until people stop fitting beats stopping at the first 50.</Point>
          )}
          {/* This rests on the findings written after reading this run's misses. */}
          {view.findings && (
            <Point status={null}>
              Most misses came from how the sentence was understood, not from the AI check: &ldquo;product directors
              who were at a cybersecurity company&rdquo; can mean directors now or then.
            </Point>
          )}
        </ul>
        {(criteria || depth) && (
          <p className="mt-4 text-sm">Settled: over the {searches}, the gap is very unlikely to be chance.</p>
        )}
      </Section>

      <Section title="The honest limit">
        <p>
          The firm is invented, so which method wins matters more than the exact scores. One person built both the firm
          and the funnel, and tuned the funnel more than the other methods. The next step is replaying a real
          firm&apos;s past searches.
        </p>
      </Section>
    </>
  );
}

// How one of the planned comparisons came out for its first side: a settled gain, a gap that could
// be chance, or null when the run made no range for it, or settled it the other way, so a claim of
// a gain would be wrong.
function gain(view: View, id: Comparison["id"]): "settled" | "unsettled" | null {
  const comparison = view.comparisons.find((one) => one.id === id);
  if (!comparison || "missing" in comparison || comparison.interval === null) return null;
  if (!comparison.interval.settled) return "unsettled";
  return comparison.meanDifference > 0 ? "settled" : null;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-14 max-w-2xl leading-7 text-muted-foreground">
      <h2 className="mb-3 text-xl font-semibold tracking-tight text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function Point({ status, children }: { status: "settled" | "unsettled" | null; children: ReactNode }) {
  return (
    <li className="border-l-2 border-primary pl-4">
      {children}
      {status && (
        <span className={`ml-2 rounded-full border px-2 py-0.5 text-xs font-medium ${status === "settled" ? "border-primary/40 text-primary" : ""}`}>
          {status === "settled" ? "Settled" : "Not settled"}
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
    <Section title="One real search">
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
