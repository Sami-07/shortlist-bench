import { connection } from "next/server";
import { Suspense } from "react";
import { readPublishedRun } from "@/lib/bench";
import { siteDatabase } from "@/lib/db";
import { pipelineLabel } from "@/lib/pipelines";

// The size the full benchmark is planned at. A published run on a smaller firm says so.
const FULL_FIRM_PEOPLE = 20_000;

export default function Home() {
  return (
    <>
      <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-16 sm:py-24">
        <h1 className="text-4xl font-semibold tracking-tight">Shortlist Bench</h1>
        <p className="mt-4 text-lg leading-8 text-muted-foreground">
          A benchmark for searching an executive search firm&apos;s own candidate database, built on a fictional firm
          where the right answer to every search is known.
        </p>
        <section className="mt-16">
          <h2 className="text-xl font-semibold tracking-tight">Results</h2>
          <Suspense fallback={<p className="mt-4 text-muted-foreground">Loading the published run…</p>}>
            <PublishedResults />
          </Suspense>
        </section>
      </main>
      <footer className="mx-auto w-full max-w-3xl space-y-1 border-t px-6 py-8 text-sm text-muted-foreground">
        <p>All people and companies are fictional.</p>
        <p>
          Built by{" "}
          <a href="https://abdulsami.dev" className="font-medium text-primary underline-offset-4 hover:underline">
            Abdul Sami
          </a>
          , previously lead founding engineer at Roger (YC S24).
        </p>
      </footer>
    </>
  );
}

// Read on every request, so a newly published run appears without a redeploy and the build
// never needs the database.
async function PublishedResults() {
  await connection();
  const run = await readPublishedRun(siteDatabase());
  if (!run) {
    return (
      <p className="mt-4 leading-7 text-muted-foreground">
        No run has been published yet. Scores will appear here once a finished benchmark run is published.
      </p>
    );
  }

  const { firm, briefs, pipelines } = run.settings;
  const finished = run.finishedAt ? ` on ${new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" }).format(run.finishedAt)}` : "";
  return (
    <div className="mt-4 space-y-10">
      <div className="space-y-2 leading-7">
        <p>
          Run {run.id}, finished{finished}, searched a firm of{" "}
          <strong className="font-semibold text-primary">{firm.people.toLocaleString("en-US")} people</strong> with{" "}
          <strong className="font-semibold text-primary">
            {briefs.length} {briefs.length === 1 ? "brief" : "briefs"}
          </strong>
          .
        </p>
        {firm.people < FULL_FIRM_PEOPLE && (
          <p className="text-muted-foreground">
            This is an early run on a small firm. Its scores check that the pipeline works end to end; they are not the
            benchmark&apos;s result.
          </p>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs sm:text-sm">
          <thead className="border-b text-muted-foreground">
            <tr>
              <th className="py-2 pr-2 sm:pr-4 font-medium">Pipeline</th>
              <th className="py-2 pr-2 sm:pr-4 text-right font-medium">Recall in top 100</th>
              <th className="py-2 pr-2 sm:pr-4 text-right font-medium">Precision in top 10</th>
              <th className="py-2 pr-2 sm:pr-4 text-right font-medium">Precision in top 30</th>
              <th className="py-2 pr-2 sm:pr-4 text-right font-medium">Median latency</th>
              <th className="py-2 text-right font-medium">Cost per search</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {pipelines.map((pipeline) => {
              const rows = run.results.filter((result) => result.pipeline === pipeline);
              return (
                <tr key={pipeline} className="border-b">
                  <td className="py-2 pr-2 sm:pr-4 font-medium">{pipelineLabel(pipeline)}</td>
                  <td className="py-2 pr-2 sm:pr-4 text-right">{percent(mean(rows.map((row) => row.recallAt100)))}</td>
                  <td className="py-2 pr-2 sm:pr-4 text-right">{percent(mean(rows.map((row) => row.precisionAt10)))}</td>
                  <td className="py-2 pr-2 sm:pr-4 text-right">{percent(mean(rows.map((row) => row.precisionAt30)))}</td>
                  <td className="py-2 pr-2 sm:pr-4 text-right">{Math.round(median(rows.map((row) => row.latencyMs)))} ms</td>
                  <td className="py-2 text-right">{dollars(mean(rows.map((row) => row.costUsd)))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-sm leading-6 text-muted-foreground">
        Scores are averaged over the run&apos;s briefs. Latency is measured end to end on the machine that ran the
        benchmark, including its network round trip to the database.
      </p>

      <div>
        <h3 className="font-semibold">Briefs in this run</h3>
        <ul className="mt-3 divide-y border-y text-sm">
          {briefs.map((brief) => (
            <li key={brief.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
              <span>
                <span className="mr-2 font-medium text-muted-foreground">{brief.id}</span>
                {brief.sentence}
              </span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {run.results.find((result) => result.briefId === brief.id)?.answerKeySize} people in the answer key
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const percent = (share: number) => `${Math.round(share * 100)}%`;
const dollars = (amount: number) => (amount === 0 ? "$0" : `$${amount.toPrecision(2)}`);
