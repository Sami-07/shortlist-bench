import type { ReactNode } from "react";
import { CHECK_SETTINGS } from "@/lib/criteria-check";
import { formatLatency, formatUsd } from "@/lib/format";
import { REVIEWS } from "@/lib/full-funnel";
import type { Rate, StoredJudge } from "@/lib/judge-score";
import type { CheckAgreement, MethodData, MethodRun, ReviewComparison } from "@/lib/method";
import { NOTES_MODEL } from "@/lib/notes-hive";
import { formatPercent, STORED_DEPTH } from "@/lib/results";

// A model's name as people know it, from the identifier its provider's API takes.
const MODEL_NAMES = new Map<string, string>([
  [CHECK_SETTINGS.haiku.model, "Claude Haiku 5.5"],
  [CHECK_SETTINGS.sonnet.model, "Claude Sonnet 5.5"],
  [NOTES_MODEL, "DeepSeek V4.1 Flash"],
]);
export const modelName = (id: string) => MODEL_NAMES.get(id) ?? id;

// The Method page's sections that show stored results, each only once its data exists, in the
// order the page shows them. The table of contents lists the same.
export function resultSections({ run, judges }: MethodData): { id: string; title: string; body: ReactNode }[] {
  const sections = [];
  if (run && run.agreement.length > 0) {
    sections.push({ id: "check-agreement", title: "How often the criteria check agrees", body: <Agreement run={run} agreement={run.agreement} /> });
  }
  if (run?.reviews) sections.push({ id: "review", title: "Fixed and adaptive review", body: <Reviews run={run} reviews={run.reviews} /> });
  if (judges.length > 0) sections.push({ id: "judge-check", title: "Judge check", body: <Judges judges={judges} /> });
  return sections;
}

const briefWords = (run: MethodRun) => `${run.briefs} ${run.set === "test" ? "test" : "practice"} ${run.briefs === 1 ? "brief" : "briefs"}`;
const count = (value: number) => value.toLocaleString("en-US");

function Agreement({ run, agreement }: { run: MethodRun; agreement: CheckAgreement[] }) {
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        Run {run.runId}, the published run, {briefWords(run)}: each verdict on one criterion for the first {REVIEWS.fixed.depth}{" "}
        people of each brief, the same people for both models. Refused, cut-off or failed checks and criteria whose truth
        cannot be told are left out. A misread brief or a company detail missing from the record also counts against
        the check, so this is not judging skill alone.
      </p>
      <Table label="Agreement of the criteria check with the hidden facts" head={["Pipeline", "Agrees", "Verdicts", "False passes", "False fails"]}>
        {agreement.map((row) => (
          <tr key={row.label} className="border-b">
            <th scope="row" className={firstCell}>{row.label}</th>
            <td className={cell}>{formatPercent(row.agree / row.scored)}</td>
            <td className={cell}>{count(row.scored)}</td>
            <td className={cell}>{count(row.falsePass)}</td>
            <td className={cell}>{count(row.falseFail)}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}

function Reviews({ run, reviews }: { run: MethodRun; reviews: ReviewComparison }) {
  const { fixed, adaptive, sweep } = reviews;
  const rPrecision = (share: number | null) => (share === null ? "Not known" : formatPercent(share));
  const rows: [string, string, string][] = [
    ["Recall in top 100", formatPercent(fixed.recallAt100), formatPercent(adaptive.recallAt100)],
    ["Precision in top 10", formatPercent(fixed.precisionAt10), formatPercent(adaptive.precisionAt10)],
    ["Precision in top 30", formatPercent(fixed.precisionAt30), formatPercent(adaptive.precisionAt30)],
    ["R-precision", rPrecision(fixed.rPrecision), rPrecision(adaptive.rPrecision)],
    ["People reviewed per search", count(Math.round(fixed.reviewed)), count(Math.round(adaptive.reviewed))],
    ["Median latency", formatLatency(null), formatLatency(adaptive.medianLatencyMs)],
  ];
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        Run {run.runId}, the published run, {briefWords(run)}, scored twice over the same verdicts: fixed review is the
        first {REVIEWS.fixed.depth} people, adaptive reads on until matches run out. The Results page&apos;s Full funnel (Haiku)
        is adaptive; Full funnel (Sonnet) checked the same first {REVIEWS.fixed.depth}, so compare it with the fixed column.
        People never checked count as not passing.
        {(fixed.rPrecision === null || adaptive.rPrecision === null) &&
          ` R-precision is not known when a brief's answer key holds more than the ${STORED_DEPTH} people a search stores.`}
        {sweep &&
          ` The checks from where adaptive review stopped down to ${sweep.depth} people a brief cost ${formatUsd(sweep.costUsd)} over all ${run.briefs} briefs${sweep.api === "batch" ? ", at batch price" : ""}.`}
      </p>
      <Table label="Fixed against adaptive review" head={["Measure", "Fixed review", "Adaptive review"]}>
        {rows.map(([name, fixedValue, adaptiveValue]) => (
          <tr key={name} className="border-b">
            <th scope="row" className={firstCell}>{name}</th>
            <td className={cell}>{fixedValue}</td>
            <td className={cell}>{adaptiveValue}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}

// A rate as its share, or as count of total, with its interval below.
function RateCell({ rate, counted = false }: { rate: Rate; counted?: boolean }) {
  return (
    <td className={cell}>
      {counted ? `${count(rate.count)} of ${count(rate.of)}` : rate.value === null ? "None" : formatPercent(rate.value)}
      {rate.low !== null && rate.high !== null && (
        <span className="block text-xs whitespace-nowrap text-muted-foreground">
          {formatPercent(rate.low)} to {formatPercent(rate.high)}
        </span>
      )}
    </td>
  );
}
const pValue = (p: number) => (p < 0.001 ? "p < 0.001" : `p = ${p.toPrecision(2)}`);

function Judges({ judges }: { judges: StoredJudge[] }) {
  const nameOf = (judge: string) => modelName(judges.find((known) => known.judge === judge)?.model ?? judge);
  // Each judge stores its comparison with every other, so each pair is shown once.
  const comparisons = judges.flatMap((judge) =>
    Object.entries(judge.comparisons)
      .filter(([other]) => judge.judge < other)
      .map(([other, comparison]) => `${nameOf(judge.judge)} and ${nameOf(other)}, ${pValue(comparison.pValue)}`),
  );
  // Every stored judge carries the same words; they are printed once.
  const meanings = [...new Set(judges.map((judge) => judge.meaning))];
  const caveats = [...new Set(judges.flatMap((judge) => judge.caveats))];
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        Apart from any search, each model judged the same people, with the criteria check&apos;s prompt, on criteria
        whose truth is known. Each share has its 95% interval.
      </p>
      <Table label="Judge check" wide head={["Model", "Accuracy", "Near-misses let through", "False passes", "False fails", "No verdict", "Run"]}>
        {judges.map(({ judge, model, thinking, score, latencyMs }) => (
          <tr key={judge} className="border-b">
            <th scope="row" className={firstCell}>
              {modelName(model)}
              <span className="block text-xs font-normal text-muted-foreground">{thinking}</span>
            </th>
            <RateCell rate={score.accuracy} />
            <RateCell rate={score.nearMissesLetThrough} counted />
            <RateCell rate={score.falsePass} />
            <RateCell rate={score.falseFail} />
            <td className={cell}>
              {count(score.noVerdict)} of {count(score.pairs)}
            </td>
            <td className={cell}>{latencyMs === null ? "Batch API" : `Live, median ${formatLatency(latencyMs.median)}`}</td>
          </tr>
        ))}
      </Table>
      <div className="mt-6 max-w-2xl space-y-2 text-sm leading-6 text-muted-foreground">
        <p>
          A near-miss misses exactly one criterion; one let through was passed on all, so a search would wrongly take
          them. A pair with no verdict (a refused, cut-off or unreadable reply) counts as wrong. False passes are counted
          over pairs whose truth is false, false fails over those whose truth is true.
        </p>
        {comparisons.length > 0 && <p>Compared call by call with an exact sign test: {comparisons.join("; ")}. No winner is declared.</p>}
        {meanings.map((meaning) => (
          <p key={meaning}>{meaning}</p>
        ))}
        <ul className="list-disc space-y-1 pl-5">
          {caveats.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      </div>
    </>
  );
}

const cell = "py-3 pl-4 text-right";
const firstCell = "sticky left-0 bg-background py-3 pr-4 text-left font-medium";

// A wide table keeps a minimum width and scrolls on a phone; the others fit the screen.
function Table({ label, head, wide = false, children }: { label: string; head: string[]; wide?: boolean; children: ReactNode }) {
  return (
    <ScrollBox label={label}>
      <table className={`w-full text-sm ${wide ? "min-w-[40rem]" : ""}`}>
        <caption className="sr-only">{label}</caption>
        <thead className="border-b text-muted-foreground">
          <tr>
            {head.map((name, i) => (
              <th key={name} scope="col" className={i === 0 ? firstCell : "py-3 pl-4 text-right font-medium"}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular-nums">{children}</tbody>
      </table>
    </ScrollBox>
  );
}

// A wide table scrolls inside its own box on a narrow screen, and the box takes keyboard focus.
export function ScrollBox({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="relative mt-6 overflow-x-auto">
      {children}
    </div>
  );
}
