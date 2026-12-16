import type { Metadata } from "next";
import { Suspense } from "react";
import { MissesView } from "@/components/misses-view";
import { readPublishedRun } from "@/lib/bench";
import { siteDatabase } from "@/lib/db";
import { readMisses } from "@/lib/misses";
import { chooseSearch } from "@/lib/misses-view";

export const metadata: Metadata = {
  title: "Misses · Shortlist Bench",
  description: "Who each search pipeline failed to find in a fictional executive search firm's database, why, and where the evidence was.",
};

export default function MissesPage({ searchParams }: PageProps<"/misses">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-5 pb-24 sm:px-8">
      <header className="pt-16 sm:pt-24">
        <p className="text-sm font-medium tracking-wide text-primary">Misses</p>
        <h1 className="mt-4 max-w-3xl text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          Who each pipeline failed to find, and why.
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-8 text-muted-foreground">
          A miss is someone who truly matches a brief but is not in the pipeline&apos;s first 100 results, where recall
          is measured. Each one has a reason, worked out from the facts behind the firm, and the piece of their record
          that held the evidence.
        </p>
      </header>
      {/* The fallback fills the screen so the footer stays out of view while the misses load. */}
      <Suspense fallback={<p className="mt-12 min-h-svh text-muted-foreground">Loading the misses…</p>}>
        <PublishedMisses searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

// Read on every request through the site's login, which can read stored runs and nothing else.
async function PublishedMisses({ searchParams }: { searchParams: PageProps<"/misses">["searchParams"] }) {
  const { pipeline, brief } = await searchParams;
  const site = siteDatabase();
  const run = await readPublishedRun(site);
  if (!run) {
    return <p className="mt-12 leading-7 text-muted-foreground">No run has been published yet, so there are no misses to show.</p>;
  }
  const choice = chooseSearch(run, {
    ...(typeof pipeline === "string" ? { pipeline } : {}),
    ...(typeof brief === "string" ? { brief } : {}),
  });
  const misses = await readMisses(site, run.id, choice.briefId, choice.pipeline);
  return <MissesView choice={choice} misses={misses} />;
}
