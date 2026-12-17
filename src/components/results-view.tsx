import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { AnimatedNumber } from "@/components/animated-number";
import { LlmEvalsSummary } from "@/components/llm-evals";
import { modelName } from "@/components/method-results";
import { RecallCostChart } from "@/components/recall-cost-chart";
import { ReviewDepthChart } from "@/components/review-depth-chart";
import { formatDate, formatLatency, formatUsd } from "@/lib/format";
import { JEV_MODEL } from "@/lib/jev";
import type { StoredJudge } from "@/lib/judge-score";
import { PARSE_EFFORT, PARSE_MODEL } from "@/lib/funnel-criteria";
import { pipelineLabel } from "@/lib/pipelines";
import { REVIEWS } from "@/lib/review-rule";
import { formatPercent, type Comparison, type PipelineSummary, type ResultsView as View } from "@/lib/results";

// The size the full benchmark is planned at. A published run on a smaller firm says so.
const FULL_FIRM_PEOPLE = 20_000;

const searchesName = (set: View["set"]) => (set === "test" ? "test searches" : "practice searches");

// Everything the Results page shows from the published run. A view whose data the run does not
// hold is left out entirely.
export function ResultsView({ view, judges = [] }: { view: View; judges?: StoredJudge[] }) {
  const searches = `${view.briefs.length} ${searchesName(view.set)}`;
  const familySizes = [...new Set(view.families.map((family) => family.briefs))];
  const largestFamily = Math.max(...familySizes);
  const familySize = `${familySizes.length === 1 ? "" : "at most "}${largestFamily} ${largestFamily === 1 ? "search" : "searches"} each`;
  return (
    <>
      <RunFigures view={view} />
      <RunCaveats view={view} />

      {view.findings && <Findings findings={view.findings} />}

      <Section title="Results by search method">
        <p className="max-w-2xl leading-7 text-muted-foreground">
          Each row is one way of searching, averaged over the {searches}. Criteria search was tuned on ten practice
          searches; the other methods were hardly tuned.{" "}
          <Link href="/method#pipelines" className="text-primary underline-offset-4 hover:underline">How each method works</Link>.
        </p>
        <MethodTable view={view} />
      </Section>

      {view.accepted && (
        <Section title="How many matches were wrong">
          <WrongMatches accepted={view.accepted} />
        </Section>
      )}

      {(judges.length > 0 || view.reading) && (
        <Section title="Which AI model reads best? (LLM evals)">
          {view.reading && <SentenceReading reading={view.reading} />}
          {judges.length > 0 && (
            <>
              <h3 className="mt-10 text-lg font-semibold">Answering questions about a person</h3>
              <LlmEvalsSummary judges={judges} />
            </>
          )}
        </Section>
      )}

      <Section title="What to improve next">
        <p className="max-w-2xl leading-7 text-muted-foreground">None of these is tested or in the scores yet.</p>
        <ul className="mt-4 max-w-2xl list-disc space-y-2 pl-5 leading-7 text-muted-foreground">
          <li>
            Let the recruiter correct how the sentence was read. Does &ldquo;ran marketing&rdquo; mean VPs and above, or
            directors too?
          </li>
          <li>Try a stronger model for reading the sentence. Today {modelName(PARSE_MODEL)} does it at {PARSE_EFFORT} effort.</li>
          <li>
            Put the titles people actually use into the meaning search. Today it searches with the sentence as typed. For
            &ldquo;engineering leaders&rdquo;, it would also search for VP of Engineering, Head of Engineering and CTO
            (query expansion).
          </li>
          <li>Replay a real firm&apos;s past searches.</li>
        </ul>
      </Section>

      <details className="mt-20 border-t pt-6 sm:mt-24">
        <summary className="cursor-pointer text-lg font-semibold">More detail: statistics, costs and all {searches}</summary>
        <Section title="Right people found, against cost">
          <p className="max-w-2xl leading-7 text-muted-foreground">
            Each dot is one search method, averaged over the {searches}. Higher is better; further left is cheaper. Each
            step along the bottom is ten times the cost of the last.{" "}
            <Link href="/method#pipelines" className="text-primary underline-offset-4 hover:underline">How each method works</Link>.
          </p>
          <div className="mt-8">
            <RecallCostChart pipelines={view.pipelines} />
          </div>
        </Section>

        <Section title="How time and cost were measured">
          <MeasuringNotes view={view} />
        </Section>

        <Section title="Four comparisons fixed before the test">
          <Comparisons view={view} />
        </Section>

        <Section title="Results by type of search">
          <p className="max-w-2xl leading-7 text-muted-foreground">
            The searches come in six types, each built to trip up a different way of searching. Each cell gives right
            people found, then right in the first 10 below it. These only describe what happened: {familySize} are too
            few for a range.
          </p>
          <FamilyTable view={view} />
        </Section>

        {view.reviewDepth && (
          <Section title="How much reading more people helps">
            <p className="max-w-2xl leading-7 text-muted-foreground">
              {view.reviewDepth.label} checks people one by one. Reading more people costs more; this shows how many more
              of the right people it finds, averaged over {view.reviewDepth.briefs} {searchesName(view.set)}.
            </p>
            <ReviewDepthChart depth={view.reviewDepth} />
          </Section>
        )}

        <Section title={`The ${searchesName(view.set)}`}>
          <SearchList view={view} />
        </Section>
      </details>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-20 sm:mt-24">
      <h2 className="mb-4 text-2xl font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

function Term({ children }: { children: ReactNode }) {
  return <span className="font-medium text-foreground">{children}</span>;
}

export function RunFigures({ view }: { view: View }) {
  const figures = [
    view.sampledPeople === null
      ? { value: view.firmPeople, label: "synthetic people in the firm" }
      : {
          value: view.sampledPeople,
          label: `people searched, a sample of the ${view.firmPeople.toLocaleString("en-US")}`,
        },
    { value: view.briefs.length, label: searchesName(view.set) },
    { value: view.pipelines.length, label: "search methods compared" },
  ];
  return (
    <dl className="mt-12 grid gap-4 border-y py-8 sm:grid-cols-3 sm:gap-6">
      {figures.map((figure) => (
        // On a phone each figure takes a line, number then label: three columns are too narrow
        // there for a number such as 20,000.
        <div
          key={figure.label}
          className="flex flex-row-reverse items-baseline justify-end gap-3 sm:flex-col-reverse sm:items-start sm:gap-1"
        >
          <dt className="text-xs leading-5 text-muted-foreground sm:text-sm">{figure.label}</dt>
          <dd className="text-3xl font-semibold tracking-tight sm:text-5xl">
            <AnimatedNumber value={figure.value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function RunCaveats({ view }: { view: View }) {
  return (
    <div className="mt-6 max-w-2xl space-y-2 text-sm leading-6 text-muted-foreground">
      {view.finishedAt && <p>These numbers come from the run finished on {formatDate(view.finishedAt)}.</p>}
      {view.sampledPeople !== null && (
        <p>
          It searched only {view.sampledPeople.toLocaleString("en-US")} of the firm&apos;s{" "}
          {view.firmPeople.toLocaleString("en-US")} people, a sample picked to hold right people for every practice
          search, so its scores are far easier than the full firm&apos;s and only compare the methods with each other.
          Each search&apos;s right people are counted only within the sample.
        </p>
      )}
      {view.sampledPeople === null && view.firmPeople < FULL_FIRM_PEOPLE && (
        <p>It ran on a small firm. Its scores check that the methods work end to end; they are not the real result.</p>
      )}
      {view.set === "dev" && (
        <p>It was scored on the practice searches used for tuning, not on the test searches kept back for results.</p>
      )}
    </div>
  );
}

function Findings({ findings }: { findings: NonNullable<View["findings"]> }) {
  return (
    <Section title="What we found">
      <ol className="grid gap-8 sm:grid-cols-2">
        {findings.map((finding, i) => (
          <li key={finding.title} className="border-t-2 border-primary pt-4">
            <p className="text-sm font-medium text-primary tabular-nums">{String(i + 1).padStart(2, "0")}</p>
            <h3 className="mt-2 font-semibold">{finding.title}</h3>
            <p className="mt-2 leading-7 text-muted-foreground">{finding.body}</p>
          </li>
        ))}
      </ol>
    </Section>
  );
}

const cell = "py-3 pr-4 text-right";
const headCell = "py-3 pr-4 text-right font-medium";
// The first column stays put while a wide table scrolls sideways on a phone.
const firstCell = "sticky left-0 bg-background py-3 pr-4";

// A wide table scrolls inside its own box on a narrow screen. The box takes keyboard focus so it
// can be scrolled without a mouse. It is positioned so the table's screen-reader-only text, which
// is positioned absolutely, stays inside it instead of widening the page.
function TableScroller({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="relative mt-8 overflow-x-auto">
      {children}
    </div>
  );
}

const REVIEW_WORDS: Record<NonNullable<PipelineSummary["review"]>, string> = {
  adaptive: "Keeps reading until people stop fitting",
  fixed: "Checks only the first 50",
};

// The searches without an AI model cost a fraction of a cent too small to mean anything in a table.
const tableCost = (usd: number) => (usd > 0 && usd < 0.0001 ? "under $0.0001" : formatUsd(usd));

function MethodTable({ view }: { view: View }) {
  const depth = view.reviewDepth;
  const { adaptive } = REVIEWS;
  const atTop = (share: number | null) => (share === null ? "—" : formatPercent(share));
  const overStored = view.keysOverStoredDepth.length;
  return (
    <>
      <TableScroller label="Results by search method">
        <table className="w-full min-w-[36rem] text-left text-sm">
          <caption className="sr-only">Scores, time and cost per search method</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className={`${firstCell} font-medium`}>Search method</th>
              <th scope="col" className={headCell}>Right people found</th>
              <th scope="col" className={headCell}>Right in the first 10</th>
              <th scope="col" className={headCell}>Right people at the top</th>
              <th scope="col" className={headCell}>Time</th>
              <th scope="col" className="py-3 text-right font-medium">Cost per search</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {view.pipelines.map((pipeline) => (
              <Fragment key={pipeline.pipeline}>
                <tr className="border-b">
                  <th scope="row" className={`${firstCell} font-medium`}>
                    {pipeline.label}
                    {pipeline.review && (
                      <span className="block text-xs font-normal text-muted-foreground">{REVIEW_WORDS[pipeline.review]}</span>
                    )}
                  </th>
                  <td className={cell}>{formatPercent(pipeline.recallAt100)}</td>
                  <td className={cell}>{formatPercent(pipeline.precisionAt10)}</td>
                  <td className={cell}>{atTop(pipeline.rPrecision)}</td>
                  <td className={cell}>{formatLatency(pipeline.medianLatencyMs)}</td>
                  <td className="py-3 text-right">{tableCost(pipeline.costUsd)}</td>
                </tr>
                {/* Checking only the first 50 is scored on the same searches as reading on, so it
                    gets its own row only when reading on made the method's list. */}
                {pipeline.pipeline === depth?.pipeline && pipeline.review === "adaptive" && depth.fixed && (
                  <tr className="border-b">
                    <th scope="row" className={`${firstCell} font-medium`}>
                      {pipeline.label}
                      <span className="block text-xs font-normal text-muted-foreground">{REVIEW_WORDS.fixed}, as live search does</span>
                    </th>
                    <td className={cell}>{formatPercent(depth.fixed.recallAt100)}</td>
                    <td className={cell}>{formatPercent(depth.fixed.precisionAt10)}</td>
                    <td className={cell}>{atTop(depth.fixed.rPrecision)}</td>
                    <td className={cell}>—</td>
                    <td className="py-3 text-right">{depth.fixed.costUsd === null ? "—" : formatUsd(depth.fixed.costUsd)}</td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </TableScroller>
      <dl className="mt-6 grid max-w-3xl gap-2 text-sm leading-6 text-muted-foreground">
        <Definition term="Right people found (recall at 100)">
          of the people who truly fit a search, the share in its first 100 results. If 40 people fit and 30 of them are
          in the first 100, that is 75%.
        </Definition>
        <Definition term="Right in the first 10 (precision at 10)">
          of the first 10 results, the share who truly fit. 7 right out of 10 is 70%.
        </Definition>
        <Definition term="Right people at the top (R-precision)">
          if 20 people fit a search, the share of its first 20 results who fit; 15 of 20 is 75%. A search with few
          right people can still reach 100%.
          {overStored > 0
            ? ` A dash means it cannot be known: ${overStored} ${overStored === 1 ? "search has" : "searches have"} more than 100 right people, ` +
              "and only each search's first 100 results are kept, except by the AI-checked methods, which keep their whole order."
            : view.pipelines.some((pipeline) => pipeline.rPrecision === null) && " A dash means the run did not keep it."}
        </Definition>
        {view.pipelines.some((pipeline) => pipeline.review !== null) && (
          <Definition term="AI check">
            an AI model reads each person&apos;s record and checks them against the search. &ldquo;Keeps reading until
            people stop fitting&rdquo; means it reads in pages of {adaptive.pageSize} until{" "}
            {adaptive.pageSize * adaptive.emptyPages} people in a row fail, up to {adaptive.depth.toLocaleString("en-US")}.
            People never read count as not fitting.
            {depth?.adaptive &&
              depth.fixed &&
              (depth.fixed.costUsd === null
                ? " The row that checks only the first 50 is scored on the same searches, so it has no time of its own, and no cost: the run did not keep which person each check was about."
                : " The row that checks only the first 50 is scored on the same searches, so it has no time of its own. Its cost is what checking those 50 people would have cost live.")}
          </Definition>
        )}
      </dl>
    </>
  );
}

function MeasuringNotes({ view }: { view: View }) {
  const depth = view.reviewDepth;
  return (
    <>
      {view.reach && (
        <p className="max-w-2xl leading-7 text-muted-foreground">
          Of the {view.reach.right.toLocaleString("en-US")} people who truly fit, {view.reach.inReach.toLocaleString("en-US")} were in the first{" "}
          {view.reach.depth.toLocaleString("en-US")} that {view.reach.label} could read and {view.reach.found.toLocaleString("en-US")} ended in
          its first 100: the search lost {view.reach.right - view.reach.inReach} before any check, the AI check{" "}
          {view.reach.inReach - view.reach.found}, by stopping early or judging wrongly.
        </p>
      )}
      <dl className="mt-4 grid max-w-3xl gap-2 text-sm leading-6 text-muted-foreground">
        <Definition term="Time">
          the middle time of one search, start to finish, on the machine that ran the test, leaving out waits for
          providers&apos; rate limits.
          {view.pipelines.some((pipeline) => pipeline.medianLatencyMs === null) &&
            " It is not measured for a method whose AI calls went through a batch service: only live calls are timed."}
          {view.pipelines.some((pipeline) => pipeline.pipeline === "full_funnel_deepseek") &&
            view.deepseekAtOnce !== null &&
            ` The other methods ran one search at a time, with nothing beside them. ${pipelineLabel("full_funnel_deepseek")} ran its searches afterwards, ${view.deepseekAtOnce} at a time, so its time was measured under that load.`}
        </Definition>
        <Definition term="Cost per search">
          what the search&apos;s paid calls cost at list prices, averaged.
          {depth?.adaptive &&
            ` ${pipelineLabel(depth.pipeline)} pays the live price for everyone it read, ${Math.round(depth.adaptive.reviewed)} people a search on average.`}
          {view.pipelines.some((pipeline) => pipeline.pipeline === "full_funnel_sonnet" && pipeline.medianLatencyMs === null) &&
            ` ${pipelineLabel("full_funnel_sonnet")} checked its first 50 people through a batch service, at half the live price.`}
        </Definition>
      </dl>
    </>
  );
}

function WrongMatches({ accepted }: { accepted: NonNullable<View["accepted"]> }) {
  const { label, totals, reasons, checks, jevWrongInMisread } = accepted;
  const right = totals.accepted - totals.acceptedWrongly;
  const wrongShare = totals.acceptedWrongly / totals.accepted;
  const count = (value: number) => value.toLocaleString("en-US");
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        Across the {totals.searches} test searches, {label} accepted {count(totals.accepted)} people as matches.{" "}
        {typeof totals.averageRightShare === "number" &&
          `In an average search, ${formatPercent(totals.averageRightShare)} of the people it accepted were right. `}
        Counting everyone from all {totals.searches} searches together, it was {formatPercent(1 - wrongShare)}:{" "}
        {count(right)} right and {count(totals.acceptedWrongly)} wrong. In {totals.searchesNoneWrong} of the{" "}
        {totals.searches} searches, nobody was wrongly accepted.
      </p>
      <div
        role="img"
        aria-label={`${count(right)} right and ${count(totals.acceptedWrongly)} wrong, out of ${count(totals.accepted)} accepted.`}
        className="mt-6 max-w-2xl"
      >
        <div aria-hidden="true" className="flex h-8 overflow-hidden rounded-md text-xs font-medium">
          <div className="flex items-center bg-primary px-2 text-primary-foreground" style={{ width: `${(1 - wrongShare) * 100}%` }}>
            {count(right)} right
          </div>
          <div className="flex items-center justify-end bg-muted-foreground/30 px-2 whitespace-nowrap" style={{ width: `${wrongShare * 100}%` }}>
            {count(totals.acceptedWrongly)} wrong
          </div>
        </div>
      </div>
      <table className="mt-8 w-full max-w-2xl text-left text-sm">
        <caption className="sr-only">Why the wrong matches were accepted</caption>
        <thead className="border-b text-muted-foreground">
          <tr>
            <th scope="col" className="py-3 pr-4 font-medium">What went wrong</th>
            <th scope="col" className="py-3 text-right font-medium">People</th>
          </tr>
        </thead>
        <tbody>
          {reasons.map((reason) => (
            <tr key={reason.what} className="border-b align-top">
              <td className="py-3 pr-4 leading-6">{reason.what}</td>
              <td className="py-3 text-right tabular-nums">{count(reason.people)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <WrongByCheck checks={checks} jevWrongInMisread={jevWrongInMisread} />
      <div className="mt-6 max-w-2xl space-y-2 leading-7 text-muted-foreground">
        <p>
          Fixing these is not in the scores above. Testing a fix needs a new test with new searches, because we have now
          seen this test&apos;s mistakes.
        </p>
      </div>
    </>
  );
}

// Each AI check's totals over the people it read, both kinds of mistake side by side. Jev's row is
// no search method: it checked the people another check read, as its note says.
function WrongByCheck({ checks, jevWrongInMisread }: Pick<NonNullable<View["accepted"]>, "checks" | "jevWrongInMisread">) {
  const count = (value: number) => value.toLocaleString("en-US");
  const jevCheck = checks.find((check) => check.model === JEV_MODEL);
  const others = checks.filter((check) => check !== jevCheck);
  const jev = jevCheck && {
    totals: jevCheck.totals,
    // Both sides of the trade, said only when the numbers show it.
    trade:
      others.every((other) => jevCheck.totals.acceptedWrongly < other.totals.acceptedWrongly) &&
      others.every((other) => jevCheck.totals.rightTurnedDown > other.totals.rightTurnedDown),
  };
  const cell = "py-3 pl-4 text-right";
  return (
    <>
      <p className="mt-8 max-w-2xl leading-7 text-muted-foreground">
        Each AI check over the people it read: how many it accepted, how many of those were wrong, and how many right
        people it turned down.
      </p>
      <div role="region" aria-label="Wrong matches by AI check" tabIndex={0} className="relative mt-4 max-w-2xl overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Wrong matches and right people turned down, by AI check</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className="sticky left-0 bg-background py-3 pr-4 text-left font-medium">AI check</th>
              <th scope="col" className={`${cell} font-medium`}>Accepted</th>
              <th scope="col" className={`${cell} font-medium`}>Wrong</th>
              <th scope="col" className={`${cell} font-medium`}>Right people turned down</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {checks.map((check) => (
              <tr key={check.model} className="border-b">
                <th scope="row" className="sticky left-0 bg-background py-3 pr-4 text-left font-medium">{modelName(check.model)}</th>
                <td className={cell}>{count(check.totals.accepted)}</td>
                <td className={cell}>
                  {count(check.totals.acceptedWrongly)} ({formatPercent(check.totals.acceptedWrongly / check.totals.accepted)})
                </td>
                <td className={cell}>
                  {count(check.totals.rightTurnedDown)} of {count(check.totals.rightRead)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {jev && (
        <div className="mt-6 max-w-2xl space-y-2 leading-7 text-muted-foreground">
          <p>
            {jev.trade && `${modelName(JEV_MODEL)} accepted the fewest wrong people but turned down the most right people. `}
            {jevWrongInMisread !== null &&
              `${jevWrongInMisread >= 0.9 * jev.totals.acceptedWrongly ? `Nearly all its wrong ones (${count(jevWrongInMisread)} of ${count(jev.totals.acceptedWrongly)})` : `${count(jevWrongInMisread)} of its ${count(jev.totals.acceptedWrongly)} wrong ones`} come from sentences Haiku's method misread.`}
          </p>
          <p>
            {modelName(JEV_MODEL)} was tried after the main test on the people Haiku read, so it is not a search method
            here. DeepSeek read a slightly different set of people.
          </p>
        </div>
      )}
    </>
  );
}

function SentenceReading({ reading }: { reading: NonNullable<View["reading"]> }) {
  return (
    <>
      <h3 className="text-lg font-semibold">Reading the sentence</h3>
      <p className="mt-2 max-w-2xl leading-7 text-muted-foreground">
        How many test sentences each method split into exactly the right requirements, so that they pick the same people
        as our answer list.
      </p>
      <ul className="mt-4 max-w-2xl space-y-3 leading-7">
        {reading.methods.map((method) => (
          <li key={method.label}>
            <span className="font-medium">{method.label}</span>: {method.searches - method.misread.length} of{" "}
            {method.searches}
            {method.misread.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-sm leading-6 text-muted-foreground">
                {method.misread.map((sentence) => (
                  <li key={sentence}>Misread &ldquo;{sentence}&rdquo;</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-4 max-w-2xl text-sm leading-6 text-muted-foreground">
        {reading.pValue !== null && reading.pValue >= 0.05 && "The gap is too close to call. "}
        This checks the job requirements in full, and takes the others, such as where someone would move, as understood.
        It was worked out after the test, from its saved results.
      </p>
    </>
  );
}

function Definition({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="inline font-medium text-foreground">{term}: </dt>
      <dd className="inline">{children}</dd>
    </div>
  );
}

function FamilyTable({ view }: { view: View }) {
  return (
    <TableScroller label="Results by type of search">
      <table className="w-full min-w-[40rem] text-left text-sm">
        <caption className="sr-only">Right people found and right in the first 10, by type of search and search method</caption>
        <thead className="border-b text-muted-foreground">
          <tr>
            <th scope="col" className={`${firstCell} w-40 font-medium sm:w-2/5`}>Type of search</th>
            {view.pipelines.map((pipeline) => (
              <th key={pipeline.pipeline} scope="col" className={headCell}>
                {pipeline.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {view.families.map((family) => (
            <tr key={family.family} className="border-b align-top">
              <th scope="row" className={`${firstCell} font-normal`}>
                <span className="font-medium">{family.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {family.hard}. {family.briefs} {family.briefs === 1 ? "search" : "searches"}.
                </span>
              </th>
              {family.cells.map((score) => (
                <td key={score.pipeline} className={cell}>
                  <span aria-hidden="true" className="block">
                    {formatPercent(score.recallAt100)}
                  </span>
                  <span aria-hidden="true" className="block text-xs text-muted-foreground">
                    {formatPercent(score.precisionAt10)}
                  </span>
                  <span className="sr-only">
                    {formatPercent(score.recallAt100)} of the right people found, {formatPercent(score.precisionAt10)} right in
                    the first 10
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroller>
  );
}

// A share's difference in percentage points. The sign comes from the unrounded share, so a range
// end just below zero reads −0.0, not 0.0 as if it touched zero.
function formatPoints(share: number): string {
  const points = Math.round(share * 1000) / 10;
  return `${share > 0 ? "+" : share < 0 ? "−" : ""}${Math.abs(points).toFixed(1)} points`;
}

function Comparisons({ view }: { view: View }) {
  const withoutInterval = view.comparisons.some((comparison) => "interval" in comparison && comparison.interval === null);
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        Each comparison takes, on every search, the first method&apos;s score minus the second&apos;s, in percentage
        points; the gap is the average. The range is where the true gap probably lies: a 98.75% range, wide enough that
        all four ranges hold together at least 95% of the time. <Term>Unlikely to be luck</Term> means the whole range is above zero or
        below it, so a gap this size would rarely come from luck alone. <Term>Too close to call</Term> means the range crosses zero,
        so the gap could be chance. These four were fixed before any method in them ran on a test search; no other pair
        is tested.
      </p>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
        The test searches come in six types, each written to one pattern, so they are not fully independent.
        {withoutInterval && " A range is made only for a run of the 30 test searches."}
      </p>
      {/* A list rather than a table, so on a phone each gap sits under its comparison instead of
          off the side of the screen. */}
      <div className="mt-8 hidden grid-cols-[1fr_7rem_13rem_8rem] gap-4 border-b pb-3 text-sm font-medium text-muted-foreground sm:grid">
        <p>Comparison</p>
        <p className="text-right">Gap</p>
        <p className="text-right">Range</p>
        <p className="text-right">Result</p>
      </div>
      <ol className="mt-8 divide-y border-y text-sm sm:mt-0 sm:border-t-0">
        {view.comparisons.map((comparison) => (
          <li key={comparison.title} className="grid gap-1 py-4 tabular-nums sm:grid-cols-[1fr_7rem_13rem_8rem] sm:gap-4">
            <div>
              <p className="font-medium">{comparison.title}</p>
              <p className="text-xs leading-5 text-muted-foreground">
                On {comparison.metric}. {comparison.question}
              </p>
            </div>
            <ComparisonFigures comparison={comparison} />
          </li>
        ))}
      </ol>
    </>
  );
}

function ComparisonFigures({ comparison }: { comparison: Comparison }) {
  if ("missing" in comparison) {
    return <p className="text-muted-foreground sm:col-span-3 sm:text-right">Left out. {comparison.missing}</p>;
  }
  const { interval } = comparison;
  return (
    <>
      <p className="sm:text-right">
        <span className="text-muted-foreground sm:sr-only">Gap: </span>
        {formatPoints(comparison.meanDifference)}
      </p>
      <p className="sm:text-right">
        <span className="text-muted-foreground sm:sr-only">Range: </span>
        {interval ? `${formatPoints(interval.low)} to ${formatPoints(interval.high)}` : "Not made"}
      </p>
      <p className="sm:text-right">
        <span className="text-muted-foreground sm:sr-only">Result: </span>
        {interval === null ? "—" : interval.settled ? <span className="font-medium">Unlikely to be luck</span> : "Too close to call"}
      </p>
    </>
  );
}

function SearchList({ view }: { view: View }) {
  return (
    <details>
      <summary className="cursor-pointer text-muted-foreground">
        Show all {view.briefs.length} {searchesName(view.set)}
      </summary>
      <ul className="mt-4 divide-y border-y text-sm">
        {view.briefs.map((brief) => (
          <li
            key={brief.id}
            className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
          >
            <span>{brief.sentence}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {brief.answerKeySize} right people{view.sampledPeople === null ? "" : " in the sample"}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
