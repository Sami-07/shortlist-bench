import Link from "next/link";
import type { ReactNode } from "react";
import { modelName } from "@/components/method-results";
import { formatLatency } from "@/lib/format";
import { JUDGE_SEARCHES } from "@/lib/judge-searches";
import type { Rate, StoredJudge } from "@/lib/judge-score";
import { formatPercent } from "@/lib/results";

// The LLM evals: each model answered the same yes-or-no questions about people whose right answers
// are known (the judge check, docs/judge-check.md). Results shows the short version, Method the
// ranges, settings and caveats. Both draw every stored model.

const count = (value: number) => value.toLocaleString("en-US");
const outOf = (rate: Rate) => `${count(rate.count)} of ${count(rate.of)}`;
const pValue = (p: number) => (p < 0.001 ? "p < 0.001" : `p = ${p.toPrecision(2)}`);
// The stored setting reads like "adaptive thinking at medium effort, as in the criteria check".
const thinkingLevel = (judge: StoredJudge) => /at (\w+) effort/.exec(judge.thinking)?.[1] ?? judge.thinking;
const cell = "py-3 pl-4 text-right";
const firstCell = "sticky left-0 bg-background py-3 pr-4 text-left font-medium";

// What the stored comparisons support, each pair once: a gap that could be chance, or which model
// got more right. A p-value under 0.05 counts as clear.
function comparisonWords(judges: StoredJudge[]): string[] {
  const nameOf = (judge: string) => modelName(judges.find((known) => known.judge === judge)?.model ?? judge);
  return judges.flatMap((judge) =>
    Object.entries(judge.comparisons)
      .filter(([other]) => judge.judge < other)
      .map(([other, comparison]) => {
        if (comparison.pValue >= 0.05) return `${nameOf(judge.judge)} and ${nameOf(other)} are too close to call (${pValue(comparison.pValue)}).`;
        const [better, worse] = comparison.difference > 0 ? [judge.judge, other] : [other, judge.judge];
        return `${nameOf(better)} got more right than ${nameOf(worse)} (${pValue(comparison.pValue)}).`;
      }),
  );
}

function EvalsTable({ label, head, children }: { label: string; head: string[]; children: ReactNode }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="relative mt-6 overflow-x-auto">
      <table className="w-full min-w-[40rem] text-sm">
        <caption className="sr-only">{label}</caption>
        <thead className="border-b text-muted-foreground">
          <tr>
            {head.map((name, i) => (
              <th key={name} scope="col" className={i === 0 ? `${firstCell} font-medium` : `${cell} font-medium`}>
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

export function LlmEvalsSummary({ judges }: { judges: StoredJudge[] }) {
  const [first] = judges;
  if (!first) return null;
  const dearest = judges.toSorted((a, b) => b.costUsd - a.costUsd)[0];
  const dearestNotBetter = dearest && judges.length > 1 && judges.some((judge) => judge !== dearest && (judge.score.accuracy.value ?? 0) >= (dearest.score.accuracy.value ?? 0));
  const notesWriter = judges.find((judge) => judge.judge === "deepseek");
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        Each AI model read the same people&apos;s records and answered {count(first.score.pairs)} yes-or-no questions whose
        right answers are known, such as &ldquo;Would this person move to Denver?&rdquo;; {count(first.score.falseFail.of)}{" "}
        of the right answers are yes and {count(first.score.falsePass.of)} no. This is separate from the search scores
        above.
      </p>
      <EvalsTable
        label="How often each AI model answered right"
        head={["Model", "Thinking", "Right answers", "Wrongly said yes", "Wrongly said no", "Accepted though one requirement is missed"]}
      >
        {judges.map((judge) => (
          <tr key={judge.judge} className="border-b">
            <th scope="row" className={firstCell}>{modelName(judge.model)}</th>
            <td className={cell}>{thinkingLevel(judge)}</td>
            <td className={cell}>
              {outOf(judge.score.accuracy)}
              {judge.score.accuracy.value !== null && ` (${formatPercent(judge.score.accuracy.value)})`}
            </td>
            <td className={cell}>{outOf(judge.score.falsePass)}</td>
            <td className={cell}>{outOf(judge.score.falseFail)}</td>
            <td className={cell}>{outOf(judge.score.nearMissesLetThrough)}</td>
          </tr>
        ))}
      </EvalsTable>
      <div className="mt-6 max-w-2xl space-y-2 leading-7 text-muted-foreground">
        {comparisonWords(judges).map((words) => (
          <p key={words}>{words}</p>
        ))}
        {dearest && dearestNotBetter && (
          <p>
            {modelName(dearest.model)}, at {thinkingLevel(dearest)} thinking, cost the most and did not do better.
          </p>
        )}
        <p className="text-sm leading-6">
          {notesWriter && `${modelName(notesWriter.model)} also wrote the recruiter notes, so it may find them easier to read. `}
          The {JUDGE_SEARCHES.length} searches behind the questions were written by AI.{" "}
          <Link href="/method#llm-evals" className="text-primary underline-offset-4 hover:underline">
            Ranges, settings and caveats
          </Link>
          .
        </p>
      </div>
    </>
  );
}

// A rate as its share, or as count of total, with its 95% range below.
function RateCell({ rate, counted = false }: { rate: Rate; counted?: boolean }) {
  return (
    <td className={cell}>
      {counted ? outOf(rate) : rate.value === null ? "None" : formatPercent(rate.value)}
      {rate.low !== null && rate.high !== null && (
        <span className="block text-xs whitespace-nowrap text-muted-foreground">
          {formatPercent(rate.low)} to {formatPercent(rate.high)}
        </span>
      )}
    </td>
  );
}

export function LlmEvalsDetail({ judges }: { judges: StoredJudge[] }) {
  // Every stored model carries the same words; they are printed once.
  const meanings = [...new Set(judges.map((judge) => judge.meaning))];
  const caveats = [...new Set(judges.flatMap((judge) => judge.caveats))];
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        The short version is on the{" "}
        <Link href="/results" className="text-primary underline-offset-4 hover:underline">Results page</Link>. Here each
        model used the AI check&apos;s own instructions, and each share has its 95% range.
      </p>
      <EvalsTable
        label="LLM evals with ranges"
        head={["Model", "Right answers", "Accepted though one requirement is missed", "Wrongly said yes", "Wrongly said no", "No answer", "How it ran"]}
      >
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
            <td className={cell}>{latencyMs === null ? "Batch" : `Live, middle time ${formatLatency(latencyMs.median)}`}</td>
          </tr>
        ))}
      </EvalsTable>
      <div className="mt-6 max-w-2xl space-y-2 text-sm leading-6 text-muted-foreground">
        <p>
          One requirement missed: the person misses exactly one of a search&apos;s three requirements, and the model said
          yes to all three, so a search would wrongly take them. A refused, cut-off or unreadable answer counts as wrong.
          Wrongly said yes is counted over questions whose right answer is no, wrongly said no over those whose right
          answer is yes. Models are compared person by person with an exact sign test.
        </p>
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
