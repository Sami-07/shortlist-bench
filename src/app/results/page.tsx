import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { ResultsView } from "@/components/results-view";
import { readPublishedRun } from "@/lib/bench";
import { siteDatabase } from "@/lib/db";
import { readJudgeChecks } from "@/lib/judge-score";
import { readRunExtras, shapeResults } from "@/lib/results";

export const metadata: Metadata = {
  title: "Results · Shortlist Bench",
  description: "How well seven search methods find the right people in a synthetic executive search firm's own records.",
};

export default function ResultsPage() {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-5 pb-24 sm:px-8">
      <Hero />
      {/* The fallback fills the screen so the text below it is out of view, and does not jump, when
          the results stream in. */}
      <Suspense fallback={<p className="mt-12 min-h-svh text-muted-foreground">Loading the results…</p>}>
        <PublishedResults />
      </Suspense>
      <section className="mt-20 max-w-2xl border-t pt-8 text-sm leading-6 text-muted-foreground sm:mt-24">
        <h2 className="font-medium text-foreground">About the data</h2>
        <p className="mt-2">
          The firm, its people, its companies and its past searches are all synthetic data. The searches were drafted with an
          AI model and reviewed by the author. Who truly fits each search is decided by code, from facts about each
          person that the search methods never see.
        </p>
      </section>
      <nav aria-label="More" className="mt-10 flex flex-col gap-3 sm:flex-row">
        <Link href="/misses" className="rounded-md border px-4 py-2 text-center text-sm font-medium hover:border-primary">
          See who was missed
        </Link>
        <Link href="/method" className="rounded-md border px-4 py-2 text-center text-sm font-medium hover:border-primary">
          How this was made
        </Link>
      </nav>
    </main>
  );
}

// The hero: the one sentence that says what this is, over a faint decorative grid.
function Hero() {
  return (
    <header className="relative pt-16 sm:pt-24">
      <div
        aria-hidden="true"
        className="hero-grid pointer-events-none absolute inset-x-0 top-0 -z-10 h-80"
      />
      <p className="text-sm font-medium tracking-wide text-primary">Results</p>
      <h1 className="mt-4 max-w-3xl text-3xl font-semibold tracking-tight text-balance sm:text-5xl sm:leading-tight">
        How well different search methods find the right people in an executive search firm&apos;s own records.
      </h1>
      <p className="mt-6 max-w-2xl text-lg leading-8 text-muted-foreground">
        The firm is synthetic data, so who truly fits every search is known exactly.
      </p>
    </header>
  );
}

// Read on every request, so a newly published run appears without a redeploy and the build
// never needs the database.
async function PublishedResults() {
  await connection();
  const site = siteDatabase();
  const run = await readPublishedRun(site);
  if (!run) {
    return (
      <p className="mt-12 leading-7 text-muted-foreground">
        No results have been published yet.
      </p>
    );
  }
  const [extras, judges] = await Promise.all([readRunExtras(site, run.id), readJudgeChecks(site)]);
  return <ResultsView view={shapeResults(run, extras)} judges={judges} />;
}
