import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { HomeView } from "@/components/home-view";
import { readPublishedRun } from "@/lib/bench";
import { siteDatabase } from "@/lib/db";
import { readExamples } from "@/lib/examples";
import { readRunExtras, shapeResults } from "@/lib/results";

export const metadata: Metadata = {
  title: "Shortlist Bench",
  description: "A test of how well search methods find the right people in an executive search firm's own records, on a synthetic firm where who truly fits every search is known.",
};

export default function HomePage() {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-5 pb-24 sm:px-8">
      <header className="pt-16 sm:pt-24">
        <p className="text-sm font-medium tracking-wide text-primary">TL;DR · 2 minute read</p>
        <h1 className="mt-4 max-w-3xl text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          A test of how well search methods find the right people in a recruiting firm&apos;s own records.
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-8 text-muted-foreground">
          It counts how many of the right people each method finds, and who it misses.
        </p>
      </header>
      {/* The fallback fills the screen so the footer stays out of view while the run loads. */}
      <Suspense fallback={<p className="mt-12 min-h-svh text-muted-foreground">Loading the results…</p>}>
        <PublishedSummary />
      </Suspense>
      <nav aria-label="Next steps" className="mt-14 flex flex-col gap-3 sm:flex-row">
        <Link href="/search" className="rounded-md bg-primary px-4 py-2 text-center text-sm font-medium text-primary-foreground hover:bg-primary/90">
          Try the search
        </Link>
        <Link href="/results" className="rounded-md border px-4 py-2 text-center text-sm font-medium hover:border-primary">
          See all results
        </Link>
      </nav>
    </main>
  );
}

// Read on every request, so a newly published run appears without a redeploy and the build
// never needs the database.
async function PublishedSummary() {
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
  const [extras, examples] = await Promise.all([readRunExtras(site, run.id), readExamples(site)]);
  return <HomeView view={shapeResults(run, extras)} examples={examples} />;
}
