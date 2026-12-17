import type { ReactNode } from "react";
import { formatLatency, formatUsd, modelName } from "@/lib/format";
import { isAdaptive, type CheckAgreement, type Judge, type MethodRun, type Rate, type Review, type ReviewResult } from "@/lib/method";
import { formatPercent } from "@/lib/results";

export type MethodData = { run: MethodRun | null; judges: Judge[] | null };

// The Method page's sections that show stored results, each only once its data exists, in the
// order the page shows them. The table of contents lists the same.
export function resultSections(data: MethodData): { id: string; title: string; body: ReactNode }[] {
  const { run, judges } = data;
  const sections = [];
  if (run && run.agreement.length > 0) {
    sections.push({ id: "check-agreement", title: "How often the criteria check agrees", body: <Agreement run={run} agreement={run.agreement} /> });
  }
  if (run?.reviews) sections.push({ id: "review", title: "Fixed and adaptive review", body: <Reviews run={run} reviews={run.reviews} /> });
  if (judges) sections.push({ id: "judge-check", title: "Judge check", body: <Judges judges={judges} /> });
  return sections;
}

const briefWords = (run: MethodRun) => `${run.briefs} ${run.set === "test" ? "test" : "practice"} ${run.briefs === 1 ? "brief" : "briefs"}`;

function Agreement({ run, agreement }: { run: MethodRun; agreement: CheckAgreement[] }) {
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        In run {run.runId}, the published run, over the {briefWords(run)}: each verdict on one criterion for one person,
        compared with the hidden facts. This is agreement with the hidden facts, not judging skill alone. A slip in reading
        the brief into criteria, or a company detail missing from the visible record, also counts against it. People whose
        truth on a criterion cannot be told are left out.
      </p>
      <Table label="Agreement of the criteria check with the hidden facts" head={["Pipeline", "Agrees", "Verdicts", "False passes", "False fails"]}>
        {agreement.map((row) => (
          <tr key={row.label} className="border-b">
            <th scope="row" className={firstCell}>{row.label}</th>
            <td className={cell}>{formatPercent(row.agree / row.scored)}</td>
            <td className={cell}>{row.scored.toLocaleString("en-US")}</td>
            <td className={cell}>{row.falsePass.toLocaleString("en-US")}</td>
            <td className={cell}>{row.falseFail.toLocaleString("en-US")}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}

const reviewWords = (review: Review) =>
  isAdaptive(review)
    ? `Adaptive: pages of ${review.pageSize}, stopping after ${review.emptyPages} pages in a row where nobody passes, at most ${review.depth}`
    : `Fixed: the top ${review.depth}`;

function Reviews({ run, reviews }: { run: MethodRun; reviews: [ReviewResult, ReviewResult] }) {
  const rows: { name: string; show: (result: ReviewResult) => string }[] = [
    { name: "Recall in top 100", show: (result) => formatPercent(result.recallAt100) },
    { name: "Precision in top 10", show: (result) => formatPercent(result.precisionAt10) },
    { name: "Precision in top 30", show: (result) => formatPercent(result.precisionAt30) },
    { name: "People reviewed per search", show: (result) => Math.round(result.reviewed).toLocaleString("en-US") },
    { name: "Median latency", show: (result) => formatLatency(result.medianLatencyMs) },
    { name: "Cost per search", show: (result) => formatUsd(result.costUsd) },
  ];
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        The Full funnel (Haiku) on the {briefWords(run)}, once with each review, from the same code and data: runs{" "}
        {reviews[0].runId} and {reviews[1].runId}.
      </p>
      <Table label="Fixed against adaptive review" head={["Measure", reviewWords(reviews[0].review), reviewWords(reviews[1].review)]}>
        {rows.map((row) => (
          <tr key={row.name} className="border-b">
            <th scope="row" className={firstCell}>{row.name}</th>
            <td className={cell}>{row.show(reviews[0])}</td>
            <td className={cell}>{row.show(reviews[1])}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}

const share = (rate: Rate) =>
  rate.value === null ? "None" : `${formatPercent(rate.value)} (${formatPercent(rate.low ?? rate.value)} to ${formatPercent(rate.high ?? rate.value)})`;

function Judges({ judges }: { judges: Judge[] }) {
  // Every stored judge carries the same words; they are printed once.
  const meanings = [...new Set(judges.map((judge) => judge.meaning))];
  const caveats = [...new Set(judges.flatMap((judge) => judge.caveats))];
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        Apart from any search, each model judged the same people against criteria whose truth the hidden facts give,
        with the criteria check&apos;s own prompt. Each figure has its 95% interval.
      </p>
      <Table label="Judge check" head={["Model", "Accuracy", "False passes", "False fails", "Pairs", "Run"]}>
        {judges.map((judge) => (
          <tr key={judge.judge} className="border-b">
            <th scope="row" className={firstCell}>
              {modelName(judge.model)}
              <span className="block text-xs font-normal text-muted-foreground">{judge.thinking}</span>
            </th>
            <td className={cell}>{share(judge.score.accuracy)}</td>
            <td className={cell}>{share(judge.score.falsePass)}</td>
            <td className={cell}>{share(judge.score.falseFail)}</td>
            <td className={cell}>{judge.score.pairs.toLocaleString("en-US")}</td>
            <td className={cell}>{judge.latencyMs === null ? "Batch API" : `Live, median ${formatLatency(judge.latencyMs.median)}`}</td>
          </tr>
        ))}
      </Table>
      <div className="mt-6 max-w-2xl space-y-2 text-sm leading-6 text-muted-foreground">
        {meanings.map((meaning) => (
          <p key={meaning}>{meaning}</p>
        ))}
        <ul className="list-disc space-y-1 pl-5">
          {caveats.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
        <p>
          False passes are counted over the pairs whose truth is false, false fails over those whose truth is true.
        </p>
      </div>
    </>
  );
}

const cell = "py-3 pl-4 text-right";
const firstCell = "sticky left-0 bg-background py-3 pr-4 text-left font-medium";

// A wide table scrolls inside its own box on a narrow screen, and the box takes keyboard focus.
function Table({ label, head, children }: { label: string; head: string[]; children: ReactNode }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="relative mt-6 overflow-x-auto">
      <table className="w-full min-w-[36rem] text-sm">
        <caption className="sr-only">{label}</caption>
        <thead className="border-b text-muted-foreground">
          <tr>
            {head.map((name, i) => (
              <th key={name} scope="col" className={i === 0 ? `${firstCell}` : "py-3 pl-4 text-right font-medium"}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular-nums">{children}</tbody>
      </table>
    </div>
  );
}
