import type { Metadata } from "next";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { ExampleSearches } from "@/components/example-searches";
import { LiveSearch } from "@/components/live-search";
import { liveDatabase, siteDatabase } from "@/lib/db";
import { readExamples } from "@/lib/examples";
import { ACCESS_COOKIE, linkDailySearches, REFUSALS } from "@/lib/live-search";

export const metadata: Metadata = {
  title: "Search · Shortlist Bench",
  description: "Example searches of a synthetic executive search firm's records, with the criteria taken from each search and a quote as proof for every person found.",
};

export default function SearchPage({ searchParams }: PageProps<"/search">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-5 pb-24 sm:px-8">
      <header className="pt-16 sm:pt-24">
        <p className="text-sm font-medium tracking-wide text-primary">Search</p>
        <h1 className="mt-4 max-w-3xl text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          Search the firm&apos;s records in plain English.
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-8 text-muted-foreground">
          The search splits your sentence into criteria and finds people in their profiles, notes and past searches.
          Then an AI model checks each person against every criterion and quotes the proof.
        </p>
      </header>
      {/* Without an access link's cookie, the box stays as it is drawn ahead of time. */}
      <Suspense fallback={<SearchBox linkRefused={false} />}>
        <SearchBoxForVisitor searchParams={searchParams} />
      </Suspense>
      {/* The fallback fills the screen so the footer stays out of view while the examples load. */}
      <Suspense fallback={<p className="mt-12 min-h-svh text-muted-foreground">Loading the example searches…</p>}>
        <Examples searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

// A visitor whose access link set the cookie gets live search, with the number of searches the
// key allows a day. The server checks the key again on every search. An access link that did not
// work comes back here with ?link=invalid; a key revoked since its cookie was set gets the same line.
async function SearchBoxForVisitor({ searchParams }: { searchParams: PageProps<"/search">["searchParams"] }) {
  const key = (await cookies()).get(ACCESS_COOKIE)?.value;
  const dailySearches = key === undefined ? null : await linkDailySearches(liveDatabase(), key);
  if (dailySearches !== null) return <LiveSearch dailySearches={dailySearches} />;
  const { link } = await searchParams;
  return <SearchBox linkRefused={key !== undefined || link === "invalid"} />;
}

function SearchBox({ linkRefused }: { linkRefused: boolean }) {
  return (
    <form role="search" className="mt-10 max-w-2xl">
      <label htmlFor="query" className="text-sm font-medium">
        Your search
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id="query"
          name="query"
          disabled
          aria-describedby="live-search-note"
          placeholder="Who are you looking for?"
          className="min-w-0 flex-1 rounded-md border bg-muted px-3 py-2 text-sm disabled:cursor-not-allowed"
        />
        <button type="submit" disabled className="rounded-md border px-4 py-2 text-sm font-medium text-muted-foreground disabled:cursor-not-allowed">
          Search
        </button>
      </div>
      {linkRefused && (
        <p role="alert" className="mt-2 text-sm font-medium">
          {REFUSALS.link_not_working.message}
        </p>
      )}
      <p id="live-search-note" className="mt-2 text-sm text-muted-foreground">
        Live search needs an invite link. The examples below were run ahead of time and work for everyone.
      </p>
    </form>
  );
}

// Read on every request through the site's login, so newly made examples appear without a redeploy.
async function Examples({ searchParams }: { searchParams: PageProps<"/search">["searchParams"] }) {
  const { example } = await searchParams;
  const examples = await readExamples(siteDatabase());
  return <ExampleSearches examples={examples} chosen={typeof example === "string" ? example : null} />;
}
