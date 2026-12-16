import type { ReactNode } from "react";
import { AnimatedNumber } from "@/components/animated-number";
import { PipelineDiagram } from "@/components/pipeline-diagram";
import { QualityCostChart } from "@/components/quality-cost-chart";
import { ReviewDepthChart } from "@/components/review-depth-chart";
import { formatLatency, formatPercent, formatUsd, type PipelineSummary, type ResultsView as View } from "@/lib/results";

// The size the full benchmark is planned at. A published run on a smaller firm says so.
const FULL_FIRM_PEOPLE = 20_000;

// Readers see "practice briefs" for the dev set; the run caveats say once that it is the dev set.
const briefsName = (set: View["set"]) => (set === "test" ? "test briefs" : "practice briefs");

// Everything the Results page shows from the published run. A view whose data the run does not
// hold is left out entirely.
export function ResultsView({ view }: { view: View }) {
  const briefWord = briefsName(view.set);
  return (
    <>
      <RunFigures view={view} />
      <RunCaveats view={view} />

      <Section title="Quality against cost per search">
        <p className="max-w-2xl leading-7 text-muted-foreground">
          Each dot is one pipeline, averaged over the {view.briefs.length} {briefWord}. Higher is better; further
          left is cheaper. The cost axis is logarithmic: each step is ten times the last.
        </p>
        <div className="mt-8">
          <QualityCostChart pipelines={view.pipelines} />
        </div>
      </Section>

      {view.findings && <Findings findings={view.findings} />}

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

      <Section title="Results by type of search">
        <p className="max-w-2xl leading-7 text-muted-foreground">
          The briefs fall into families, each built to trip up a different way of searching. Each cell gives recall
          in the top 100, then precision in the top 10.
        </p>
        <FamilyTable view={view} />
      </Section>

      {view.comparison && <ModelComparison comparison={view.comparison} />}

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
  const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
  const finished = view.finishedAt ? ` It finished on ${date.format(view.finishedAt)}.` : "";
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

function PipelineTable({ view }: { view: View }) {
  return (
    <>
      <TableScroller label="Results by pipeline">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <caption className="sr-only">Scores, latency and cost per pipeline</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className={`${firstCell} font-medium`}>Pipeline</th>
              <th scope="col" className={headCell}>Recall in top 100</th>
              <th scope="col" className={headCell}>Precision in top 10</th>
              <th scope="col" className={headCell}>Precision in top 30</th>
              <th scope="col" className={headCell}>Median latency</th>
              <th scope="col" className={headCell}>95th percentile latency</th>
              <th scope="col" className="py-3 text-right font-medium">Cost per search</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {view.pipelines.map((pipeline) => (
              <tr key={pipeline.pipeline} className="border-b">
                <th scope="row" className={`${firstCell} font-medium`}>{pipeline.label}</th>
                <td className={cell}>{formatPercent(pipeline.recallAt100)}</td>
                <td className={cell}>{formatPercent(pipeline.precisionAt10)}</td>
                <td className={cell}>{formatPercent(pipeline.precisionAt30)}</td>
                <td className={cell}>{formatLatency(pipeline.medianLatencyMs)}</td>
                <td className={cell}>{formatLatency(pipeline.p95LatencyMs)}</td>
                <td className="py-3 text-right">{formatUsd(pipeline.costUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroller>
      <dl className="mt-6 grid max-w-3xl gap-2 text-sm leading-6 text-muted-foreground">
        <Definition term="Recall in top 100">
          of the people who truly match a brief, the share in the first 100 results.
        </Definition>
        <Definition term="Precision in top 10 and top 30">
          of the first 10 or 30 results, the share who truly match. A brief with fewer true matches than that cannot
          reach 100%.
        </Definition>
        <Definition term="Latency">
          end to end for one search on the machine that ran the benchmark, including its round trip to the database.
          It leaves out time we spend pacing requests to a provider&apos;s rate limit, waiting after requests the
          provider refused, and recording what each call cost.
          {view.pipelines.some((pipeline) => pipeline.medianLatencyMs === null) &&
            " It is not measured for a pipeline whose model calls went through the batch API: only live calls are timed."}
        </Definition>
        <Definition term="Cost per search">what the search&apos;s paid calls cost at list prices, averaged.</Definition>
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

function ModelComparison({ comparison }: { comparison: NonNullable<View["comparison"]> }) {
  const [first, second] = comparison;
  const rows = [
    { name: "Recall in top 100", show: (summary: PipelineSummary) => formatPercent(summary.recallAt100) },
    { name: "Precision in top 10", show: (summary: PipelineSummary) => formatPercent(summary.precisionAt10) },
    { name: "Precision in top 30", show: (summary: PipelineSummary) => formatPercent(summary.precisionAt30) },
    { name: "Median latency", show: (summary: PipelineSummary) => formatLatency(summary.medianLatencyMs) },
    { name: "Cost per search", show: (summary: PipelineSummary) => formatUsd(summary.costUsd) },
  ];
  return (
    <Section title="Same pipeline, two models">
      <p className="max-w-2xl leading-7 text-muted-foreground">
        {first.label} and {second.label} are the same pipeline except for the model that checks each person against
        the brief, so the differences below come from the model alone.
      </p>
      <TableScroller label="Same pipeline, two models">
        <table className="w-full max-w-xl text-left text-sm">
          <caption className="sr-only">{first.label} against {second.label}</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className="py-3 pr-4 font-medium">Measure</th>
              <th scope="col" className={headCell}>{first.label}</th>
              <th scope="col" className="py-3 text-right font-medium">{second.label}</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((row) => (
              <tr key={row.name} className="border-b">
                <th scope="row" className="py-3 pr-4 font-medium">{row.name}</th>
                <td className={cell}>{row.show(first)}</td>
                <td className="py-3 text-right">{row.show(second)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroller>
    </Section>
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
