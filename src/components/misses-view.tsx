import Link from "next/link";
import type { ReactNode } from "react";
import type { Miss, MissReason } from "@/lib/misses";
import { groupMisses, type SearchChoice } from "@/lib/misses-view";
import type { EvidenceSource } from "@/lib/search-detail";

// Each reason's label, and what it means in one sentence.
const REASONS: Record<MissReason, { label: string; meaning: string }> = {
  hard_filter: {
    label: "Excluded by a hard filter",
    meaning:
      "The funnel's search by profile fields drops anyone whose work history fails its filters on years or industry, and its search of notes and text did not rank them high enough to keep them.",
  },
  below_cutoff: {
    label: "Ranked below the cutoff",
    meaning: "One of the funnel's two searches found them but the final ranking put them below the first 100, or neither search ranked them high enough to keep them.",
  },
  stale_title: {
    label: "Stale visible title",
    meaning: "The job the brief asks about is their newest, missing from their work history and headline. Only a note tells of it.",
  },
  note_only: { label: "Evidence only in a note", meaning: "A fact the brief asks about is written only in a recruiter's note." },
  title_variant: { label: "Title variant", meaning: "The title the brief asks about is written another way, such as Head of Engineering for VP Engineering." },
  stated_plainly: {
    label: "Stated plainly, still missed",
    meaning: "Their record states plainly what the brief asks, with no note, stale profile or title variant hiding it, and the search still missed them.",
  },
  check_wrong: {
    label: "Criteria check got it wrong",
    meaning: "These people are in the top 100, so they are not misses. The LLM check failed them on a must-have they meet, so they ranked below everyone who passed.",
  },
};

// How many people of a group show before the rest are folded away.
const SHOWN_FIRST = 5;

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

function sourceWords(source: EvidenceSource): string {
  switch (source.kind) {
    case "profile":
      return "Profile";
    case "note":
      return `Note, ${dateFormat.format(new Date(source.date))}`;
    case "past_search":
      return `Past search, ${source.year}`;
    case "company":
      return `Company record: ${source.name}`;
  }
}

const href = (pipeline: string, brief: string) => `/misses?pipeline=${encodeURIComponent(pipeline)}&brief=${encodeURIComponent(brief)}`;

export function MissesView({ choice, misses }: { choice: SearchChoice; misses: Miss[] }) {
  const brief = choice.briefs.find((entry) => entry.id === choice.briefId);
  const pipeline = choice.pipelines.find((entry) => entry.pipeline === choice.pipeline);
  if (!brief || !pipeline) throw new Error(`Run ${choice.runId} has no brief ${choice.briefId} or no pipeline ${choice.pipeline}`);
  const { missed, checkWrong } = groupMisses(misses);
  const missedCount = brief.answerKeySize - brief.found;

  return (
    <>
      <PipelinePicker choice={choice} />
      <BriefPicker choice={choice} />

      <section aria-labelledby="search-heading" className="mt-12 border-t pt-8">
        <p className="text-sm font-medium text-muted-foreground">
          {pipeline.label} on brief {brief.id}
        </p>
        <h2 id="search-heading" className="mt-2 max-w-3xl text-2xl font-semibold tracking-tight text-balance">
          {brief.sentence}
        </h2>
        <dl className="mt-6 grid grid-cols-3 gap-4 border-y py-6 sm:max-w-xl">
          <Figure value={brief.answerKeySize} label="in the answer key" />
          <Figure value={brief.found} label="found in the top 100" />
          <Figure value={missedCount} label="missed" />
        </dl>
        <p className="mt-4 max-w-2xl text-sm leading-6 text-muted-foreground">
          From run {choice.runId}, the published run
          {choice.set === "dev" ? ", scored on the practice briefs used for tuning, not the test briefs kept back for results" : ""}.
        </p>
      </section>

      {missedCount > 0 && missed.length === 0 ? (
        <p className="mt-12 max-w-2xl leading-7 text-muted-foreground">
          The reasons for this run&apos;s misses have not been worked out yet.
        </p>
      ) : (
        <Missed groups={missed} total={missedCount} />
      )}

      {checkWrong.length > 0 && (
        <section aria-labelledby="check-wrong" className="mt-16">
          <h2 id="check-wrong" className="text-xl font-semibold tracking-tight">
            Found, but the {REASONS.check_wrong.label.toLowerCase()} <Count value={checkWrong.length} />
          </h2>
          <p className="mt-2 max-w-2xl leading-7 text-muted-foreground">{REASONS.check_wrong.meaning}</p>
          <People misses={checkWrong} />
        </section>
      )}
    </>
  );
}

function PipelinePicker({ choice }: { choice: SearchChoice }) {
  return (
    <nav aria-labelledby="pipeline-heading" className="mt-12">
      <h2 id="pipeline-heading" className="text-sm font-medium">
        Pipeline
      </h2>
      <ul className="mt-3 flex flex-wrap gap-2">
        {choice.pipelines.map((entry) => {
          const current = entry.pipeline === choice.pipeline;
          return (
            <li key={entry.pipeline}>
              <Link
                href={href(entry.pipeline, choice.briefId)}
                aria-current={current ? "page" : undefined}
                className={`inline-block rounded-md border px-3 py-1.5 text-sm ${current ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary hover:text-primary"}`}
              >
                {entry.label}
                {entry.best && <span className={current ? "text-primary-foreground/80" : "text-muted-foreground"}> · best recall</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function BriefPicker({ choice }: { choice: SearchChoice }) {
  const briefWord = choice.set === "test" ? "test briefs" : "practice briefs";
  return (
    <nav aria-labelledby="brief-heading" className="mt-8">
      <details>
        <summary id="brief-heading" className="cursor-pointer text-sm font-medium">
          Choose one of the {choice.briefs.length} {briefWord}
        </summary>
        <ul className="mt-3 divide-y border-y text-sm">
          {choice.briefs.map((entry) => {
            const current = entry.id === choice.briefId;
            return (
              <li key={entry.id}>
                <Link
                  href={href(choice.pipeline, entry.id)}
                  aria-current={current ? "page" : undefined}
                  className={`flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6 ${current ? "text-primary" : "hover:text-primary"}`}
                >
                  <span>
                    <span className="mr-2 font-medium text-muted-foreground">{entry.id}</span>
                    {entry.sentence}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {entry.answerKeySize - entry.found} of {entry.answerKeySize} missed
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </details>
    </nav>
  );
}

function Missed({ groups, total }: { groups: ReturnType<typeof groupMisses>["missed"]; total: number }) {
  if (total === 0) return <p className="mt-12 leading-7 text-muted-foreground">This pipeline found everyone in the answer key.</p>;
  return (
    <section aria-labelledby="missed-heading" className="mt-12">
      <h2 id="missed-heading" className="text-xl font-semibold tracking-tight">
        The {total} {total === 1 ? "miss" : "misses"} by reason
      </h2>
      <ul className="mt-4 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {groups.map((group) => (
          <li key={group.reason}>
            <a href={`#${group.reason}`} className="flex justify-between gap-4 border-b py-2 hover:text-primary">
              <span>{REASONS[group.reason].label}</span>
              <span className="text-muted-foreground tabular-nums">{group.misses.length}</span>
            </a>
          </li>
        ))}
      </ul>
      {groups.map((group) => (
        <section key={group.reason} id={group.reason} aria-labelledby={`${group.reason}-heading`} className="mt-12 scroll-mt-8">
          <h3 id={`${group.reason}-heading`} className="text-lg font-semibold">
            {REASONS[group.reason].label} <Count value={group.misses.length} />
          </h3>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">{REASONS[group.reason].meaning}</p>
          <People misses={group.misses} />
        </section>
      ))}
    </section>
  );
}

// The first few people, then the rest folded away so a long list stays easy to scan.
function People({ misses }: { misses: Miss[] }) {
  const first = misses.slice(0, SHOWN_FIRST);
  const rest = misses.slice(SHOWN_FIRST);
  return (
    <>
      <ul className="mt-4 divide-y border-y">
        {first.map((miss) => (
          <Person key={miss.personId} miss={miss} />
        ))}
      </ul>
      {rest.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-muted-foreground">Show the other {rest.length}</summary>
          <ul className="mt-2 divide-y border-y">
            {rest.map((miss) => (
              <Person key={miss.personId} miss={miss} />
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function Person({ miss }: { miss: Miss }) {
  return (
    <li className="py-5">
      <p className="font-medium">{miss.name}</p>
      <p className="text-sm text-muted-foreground">{miss.headline}</p>
      <p className="mt-2 max-w-3xl text-sm leading-6">{miss.detail}</p>
      <div className="mt-3 max-w-3xl space-y-3 text-sm leading-6 wrap-break-word">
        {miss.evidence.map((piece) => (
          <figure key={`${piece.source.kind} ${piece.text}`}>
            <blockquote className="border-l-2 border-primary/40 pl-3">“{piece.text}”</blockquote>
            <figcaption className="mt-1 pl-3 text-xs text-muted-foreground">{sourceWords(piece.source)}</figcaption>
            {piece.wholeNote && (
              <details className="mt-1 pl-3">
                <summary className="cursor-pointer text-xs text-muted-foreground">Read the whole note</summary>
                <p className="mt-1 text-muted-foreground">{piece.wholeNote}</p>
              </details>
            )}
          </figure>
        ))}
      </div>
    </li>
  );
}

function Figure({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex flex-col-reverse gap-1">
      <dt className="text-xs leading-5 text-muted-foreground sm:text-sm">{label}</dt>
      <dd className="text-2xl font-semibold tracking-tight tabular-nums sm:text-4xl">{value}</dd>
    </div>
  );
}

function Count({ value }: { value: number }): ReactNode {
  return <span className="font-normal text-muted-foreground tabular-nums">· {value}</span>;
}
