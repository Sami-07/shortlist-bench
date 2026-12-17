import { Fragment, type ReactNode } from "react";
import { AnimatedNumber } from "@/components/animated-number";
import { PipelineDiagram } from "@/components/pipeline-diagram";
import { QualityCostChart } from "@/components/quality-cost-chart";
import { ReviewDepthChart } from "@/components/review-depth-chart";
import { formatDate, formatLatency, formatUsd } from "@/lib/format";
import { pipelineLabel } from "@/lib/pipelines";
import { formatPercent, type Comparison, type PipelineSummary, type ResultsView as View } from "@/lib/results";

// The size the full benchmark is planned at. A published run on a smaller firm says so.
const FULL_FIRM_PEOPLE = 20_000;

// Readers see "practice briefs" for the dev set; the run caveats say once that it is the dev set.
const briefsName = (set: View["set"]) => (set === "test" ? "test briefs" : "practice briefs");

// Everything the Results page shows from the published run. A view whose data the run does not
// hold is left out entirely.
export function ResultsView({ view }: { view: View }) {
  const briefWord = briefsName(view.set);
  const familySizes = [...new Set(view.families.map((family) => family.briefs))];
  const largestFamily = Math.max(...familySizes);
  const familySize = `${familySizes.length === 1 ? "" : "at most "}${largestFamily} ${largestFamily === 1 ? "brief" : "briefs"} each`;
  return (
    <>
      <RunFigures view={view} />
      <RunCaveats view={view} />

      {view.findings && <Findings findings={view.findings} />}

      <Section title="Quality against cost per search">
        <p className="max-w-2xl leading-7 text-muted-foreground">
          Each dot is one pipeline, averaged over the {view.briefs.length} {briefWord}. Higher is better; further
          left is cheaper. The cost axis is logarithmic: each step is ten times the last.
        </p>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
          The baselines were barely tuned; the funnel was tuned on ten practice briefs, the dev set.
        </p>
        <div className="mt-8">
          <QualityCostChart pipelines={view.pipelines} />
        </div>
      </Section>

      <Section title="The pipelines">
        <p className="max-w-2xl leading-7 text-muted-foreground">
          Each pipeline takes the recruiter&apos;s sentence and returns a ranked list of people from the firm&apos;s
          records. None of them can read the hidden facts that decide who truly matches.
        </p>
        <div className="mt-8">
          <PipelineDiagram pipelines={view.pipelines} />
        </div>
      </Section>

      <Section title="Results by pipeline">
        <PipelineTable view={view} />
      </Section>

      <Section title="Four comparisons fixed before the test">
        <Comparisons view={view} />
      </Section>

      <Section title="Results by type of search">
        <p className="max-w-2xl leading-7 text-muted-foreground">
          The briefs fall into families, each built to trip up a different way of searching. Each cell gives recall
          in the top 100, then precision in the top 10. These scores are descriptive only: {familySize} are
          too few for an interval.
        </p>
        <FamilyTable view={view} />
      </Section>

      {view.reviewDepth && (
        <Section title="Recall by review depth">
          <p className="max-w-2xl leading-7 text-muted-foreground">
            The {view.reviewDepth.label} pipeline has an LLM check people one by one. Checking more people costs more;
            this shows how much recall it buys, averaged over {view.reviewDepth.briefs} {briefWord}.
          </p>
          <ReviewDepthChart depth={view.reviewDepth} />
        </Section>
      )}

      <Section title="The briefs">
        <BriefList view={view} />
      </Section>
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

function RunFigures({ view }: { view: View }) {
  const figures = [
    view.sampledPeople === null
      ? { value: view.firmPeople, label: "fictional people in the firm" }
      : {
          value: view.sampledPeople,
          label: `people searched, a sample of the ${view.firmPeople.toLocaleString("en-US")}`,
        },
    { value: view.briefs.length, label: `${briefsName(view.set)} scored` },
    { value: view.pipelines.length, label: "pipelines compared" },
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
  const finished = view.finishedAt ? ` It finished on ${formatDate(view.finishedAt)}.` : "";
  return (
    <div className="mt-6 max-w-2xl space-y-2 text-sm leading-6 text-muted-foreground">
      <p>
        These numbers come from run {view.runId}, the published run.{finished}
      </p>
      {view.sampledPeople !== null && (
        <p>
          It searched only {view.sampledPeople.toLocaleString("en-US")} of the firm&apos;s{" "}
          {view.firmPeople.toLocaleString("en-US")} people, a sample picked to hold matches for every practice brief,
          so its scores are far easier than the full firm&apos;s and only compare the pipelines with each other. Each
          brief&apos;s answer key counts only the people in the sample.
        </p>
      )}
      {view.sampledPeople === null && view.firmPeople < FULL_FIRM_PEOPLE && (
        <p>
          It ran on a small firm. Its scores check that the pipelines work end to end; they are not the
          benchmark&apos;s result.
        </p>
      )}
      {view.set === "dev" && (
        <p>
          It was scored on the practice briefs, the dev set used for tuning, not on the test briefs kept back for
          results.
        </p>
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
  adaptive: "Adaptive review, the main one",
  fixed: "Fixed review of the first 50",
};

function PipelineTable({ view }: { view: View }) {
  const depth = view.reviewDepth;
  const deepseek = view.pipelines.some((pipeline) => pipeline.pipeline === "full_funnel_deepseek");
  const rPrecision = (share: number | null) => (share === null ? "—" : formatPercent(share));
  return (
    <>
      <TableScroller label="Results by pipeline">
        <table className="w-full min-w-[46rem] text-left text-sm">
          <caption className="sr-only">Scores, latency and cost per pipeline</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className={`${firstCell} font-medium`}>Pipeline</th>
              <th scope="col" className={headCell}>Recall in top 100</th>
              <th scope="col" className={headCell}>Precision in top 10</th>
              <th scope="col" className={headCell}>Precision in top 30</th>
              <th scope="col" className={`${headCell} whitespace-nowrap`}>R-precision</th>
              <th scope="col" className={headCell}>Median latency</th>
              <th scope="col" className={headCell}>95th percentile latency</th>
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
                  <td className={cell}>{formatPercent(pipeline.precisionAt30)}</td>
                  <td className={cell}>{rPrecision(pipeline.rPrecision)}</td>
                  <td className={cell}>{formatLatency(pipeline.medianLatencyMs)}</td>
                  <td className={cell}>{formatLatency(pipeline.p95LatencyMs)}</td>
                  <td className="py-3 text-right">{formatUsd(pipeline.costUsd)}</td>
                </tr>
                {/* The fixed review is scored on the same searches as the adaptive one, so it
                    gets its own row only when the adaptive review made the pipeline's list. */}
                {pipeline.pipeline === depth?.pipeline && pipeline.review === "adaptive" && depth.fixed && (
                  <tr className="border-b">
                    <th scope="row" className={`${firstCell} font-medium`}>
                      {pipeline.label}
                      <span className="block text-xs font-normal text-muted-foreground">{REVIEW_WORDS.fixed}, as live search runs</span>
                    </th>
                    <td className={cell}>{formatPercent(depth.fixed.recallAt100)}</td>
                    <td className={cell}>{formatPercent(depth.fixed.precisionAt10)}</td>
                    <td className={cell}>{formatPercent(depth.fixed.precisionAt30)}</td>
                    <td className={cell}>{rPrecision(depth.fixed.rPrecision)}</td>
                    <td className={cell}>—</td>
                    <td className={cell}>—</td>
                    <td className="py-3 text-right">{depth.fixed.costUsd === null ? "—" : formatUsd(depth.fixed.costUsd)}</td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </TableScroller>
      {view.reach && (
        <p className="mt-6 max-w-2xl leading-7 text-muted-foreground">
          Of the {view.reach.right} people who truly match, {view.reach.inReach} were in the top{" "}
          {view.reach.depth.toLocaleString("en-US")} that {view.reach.label}&apos;s review could reach and{" "}
          {view.reach.found} were found in its top 100: the search lost {view.reach.right - view.reach.inReach} before
          any check, the review {view.reach.inReach - view.reach.found}, by stopping early or judging wrongly.
        </p>
      )}
      <dl className="mt-6 grid max-w-3xl gap-2 text-sm leading-6 text-muted-foreground">
        <Definition term="Recall in top 100">
          of the people who truly match a brief, the share in the first 100 results.
        </Definition>
        <Definition term="Precision in top 10 and top 30">
          of the first 10 or 30 results, the share who truly match. A brief with fewer true matches than that cannot
          reach 100%.
        </Definition>
        <Definition term="R-precision">
          precision in the top R, where R is how many people truly match the brief, so a brief with few matches can
          still reach 100%.
          {view.keysOverStoredDepth.length > 0
            ? ` A dash means it cannot be known: ${view.keysOverStoredDepth.join(", ")} ` +
              `${view.keysOverStoredDepth.length === 1 ? "has" : "have"} more than 100 true matches, ` +
              "and only each search's top 100 is stored, except by the full funnels, which keep their whole order."
            : view.pipelines.some((pipeline) => pipeline.rPrecision === null) && " A dash means the run did not store it."}
        </Definition>
        {view.pipelines.some((pipeline) => pipeline.review !== null) && (
          <Definition term="Review">
            how many people the LLM check reads. The adaptive review reads on until pages of people stop yielding
            matches; the fixed review reads the first 50. People nobody read count as not passing.
            {depth?.adaptive &&
              depth.fixed &&
              (depth.fixed.costUsd === null
                ? " The fixed review's row is scored on the first 50 people of the same searches, so it has no latency of its own, and no cost: the run did not keep which person each check's call was about."
                : " The fixed review's row is scored on the first 50 people of the same searches, so it has no latency of its own. Its cost is what checking those 50 people would have cost live, from each one's own check.")}
          </Definition>
        )}
        <Definition term="Latency">
          end to end for one search on the machine that ran the benchmark, including its round trip to the database.
          It leaves out time we spend pacing requests to a provider&apos;s rate limit, waiting after requests the
          provider refused, and recording what each call cost.
          {view.pipelines.some((pipeline) => pipeline.medianLatencyMs === null) &&
            " It is not measured for a pipeline whose model calls went through the batch API: only live calls are timed."}
          {deepseek &&
            view.deepseekAtOnce !== null &&
            ` The other pipelines ran one search at a time, with nothing beside them. ${pipelineLabel("full_funnel_deepseek")} ran its searches afterwards, ${view.deepseekAtOnce} at a time, so its latency was measured under that load.`}
        </Definition>
        {deepseek && (
          <Definition term={pipelineLabel("full_funnel_deepseek")}>
            its checker, DeepSeek V4.1 Flash, also wrote the recruiter notes it reads.
          </Definition>
        )}
        <Definition term="Cost per search">
          what the search&apos;s paid calls cost at list prices, averaged.
          {depth?.adaptive &&
            ` ${pipelineLabel(depth.pipeline)} pays the live price for everyone its adaptive review read, ${Math.round(depth.adaptive.reviewed)} people a search on average.`}
          {view.pipelines.some((pipeline) => pipeline.pipeline === "full_funnel_sonnet" && pipeline.medianLatencyMs === null) &&
            ` ${pipelineLabel("full_funnel_sonnet")} checked its first 50 people through the batch API, at half the live price.`}
        </Definition>
      </dl>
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
        <caption className="sr-only">
          Recall in the top 100 and precision in the top 10 by family of brief and pipeline
        </caption>
        <thead className="border-b text-muted-foreground">
          <tr>
            <th scope="col" className={`${firstCell} w-40 font-medium sm:w-2/5`}>Family</th>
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
                  {family.hard}. {family.briefs} {family.briefs === 1 ? "brief" : "briefs"}.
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
                    {formatPercent(score.recallAt100)} recall in top 100, {formatPercent(score.precisionAt10)} precision in
                    top 10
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

// A share's difference in percentage points, signed so a gap reads the right way round.
function formatPoints(share: number): string {
  const points = Math.round(share * 1000) / 10;
  return `${points > 0 ? "+" : points < 0 ? "−" : ""}${Math.abs(points).toFixed(1)} points`;
}

function Comparisons({ view }: { view: View }) {
  const withoutInterval = view.comparisons.some((comparison) => "interval" in comparison && comparison.interval === null);
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        On each brief we take the first score minus the second. The gap is the average of those differences, and its
        range is a 98.75% interval from a paired t-test over the briefs, wide enough that all four ranges hold together
        at least 95% of the time. These four were fixed in the test plan before any pipeline in them ran on a test brief; no other
        pair is tested.
      </p>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
        A gap is settled when its whole range lies on one side of zero. The briefs come in six families, each written
        to one pattern, so they are not fully independent of each other.
        {withoutInterval && " A range is made only for a run of the 30 test briefs."}
      </p>
      {/* A list rather than a table, so on a phone each gap sits under its comparison instead of
          off the side of the screen. */}
      <div className="mt-8 hidden grid-cols-[1fr_7rem_13rem_6rem] gap-4 border-b pb-3 text-sm font-medium text-muted-foreground sm:grid">
        <p>Comparison</p>
        <p className="text-right">Gap</p>
        <p className="text-right">98.75% range</p>
        <p className="text-right">Settled?</p>
      </div>
      <ol className="mt-8 divide-y border-y text-sm sm:mt-0 sm:border-t-0">
        {view.comparisons.map((comparison) => (
          <li key={comparison.title} className="grid gap-1 py-4 tabular-nums sm:grid-cols-[1fr_7rem_13rem_6rem] sm:gap-4">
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
        <span className="text-muted-foreground sm:sr-only">98.75% range: </span>
        {interval ? `${formatPoints(interval.low)} to ${formatPoints(interval.high)}` : "Not made"}
      </p>
      <p className="sm:text-right">
        <span className="text-muted-foreground sm:sr-only">Settled? </span>
        {interval === null ? "—" : interval.settled ? <span className="font-medium">Settled</span> : "Not settled"}
      </p>
    </>
  );
}

function BriefList({ view }: { view: View }) {
  return (
    <details>
      <summary className="cursor-pointer text-muted-foreground">
        Show all {view.briefs.length} {briefsName(view.set)}
      </summary>
      <ul className="mt-4 divide-y border-y text-sm">
        {view.briefs.map((brief) => (
          <li
            key={brief.id}
            className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
          >
            <span>
              <span className="mr-2 font-medium text-muted-foreground">{brief.id}</span>
              {brief.sentence}
            </span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {brief.answerKeySize} people in the answer key{view.sampledPeople === null ? "" : " within the sample"}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
