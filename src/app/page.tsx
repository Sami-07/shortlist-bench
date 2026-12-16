import { connection } from "next/server";
import { Suspense } from "react";
import { ResultsView } from "@/components/results-view";
import { readPublishedRun } from "@/lib/bench";
import { siteDatabase } from "@/lib/db";
import { readRunExtras, shapeResults } from "@/lib/results";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-5 pb-24 sm:px-8">
      <Hero />
      {/* The fallback fills the screen so the text below it is out of view, and does not jump, when
          the results stream in. */}
      <Suspense fallback={<p className="mt-12 min-h-svh text-muted-foreground">Loading the published run…</p>}>
        <PublishedResults />
      </Suspense>
      <section className="mt-20 max-w-2xl border-t pt-8 text-sm leading-6 text-muted-foreground sm:mt-24">
        <h2 className="font-medium text-foreground">About the data</h2>
        <p className="mt-2">
          The firm, its people, its companies and its past searches are all invented. The briefs were drafted with an
          LLM and reviewed by the author. Who truly matches each brief is decided by code, from facts about each person
          that the search pipelines are never allowed to read.
        </p>
      </section>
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
      <p className="text-sm font-medium tracking-wide text-primary">Shortlist Bench</p>
      <h1 className="mt-4 max-w-3xl text-3xl font-semibold tracking-tight text-balance sm:text-5xl sm:leading-tight">
        A benchmark of how well search methods find the right people in an executive search firm&apos;s own database.
      </h1>
      <p className="mt-6 max-w-2xl text-lg leading-8 text-muted-foreground">
        It runs on a fictional firm, so the right answer to every search is known exactly.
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
        No run has been published yet. Scores will appear here once a finished benchmark run is published.
      </p>
    );
  }
  const extras = await readRunExtras(site, run.id);
  return <ResultsView view={shapeResults(run, extras)} />;
}
