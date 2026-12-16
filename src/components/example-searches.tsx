import Link from "next/link";
import type { ReactNode } from "react";
import { CriteriaChips, RankedPeople, SearchCost } from "@/components/search-result";
import type { StoredExample } from "@/lib/examples";
import { formatDate } from "@/lib/format";
import { pipelineLabel } from "@/lib/pipelines";
import { FAMILIES } from "@/lib/results";

// The stored example searches: links to each, then the chosen one, or the first when none is.
export function ExampleSearches({ examples, chosen }: { examples: StoredExample[]; chosen: string | null }) {
  if (examples.length === 0) {
    return <p className="mt-12 leading-7 text-muted-foreground">No example searches have been stored yet.</p>;
  }
  const example = chosen === null ? examples[0] : examples.find((one) => one.briefId === chosen);
  return (
    <>
      <ExamplePicker examples={examples} selected={example?.briefId ?? null} />
      {example ? (
        <ExampleResult example={example} />
      ) : (
        <p className="mt-12 leading-7 text-muted-foreground">There is no example search with that name. Pick one above.</p>
      )}
    </>
  );
}

function ExamplePicker({ examples, selected }: { examples: StoredExample[]; selected: string | null }) {
  return (
    <nav aria-label="Example searches" className="mt-12 wrap-break-word">
      <h2 className="text-sm font-medium text-muted-foreground">Example searches</h2>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {examples.map((example) => {
          const current = example.briefId === selected;
          return (
            <li key={example.briefId}>
              <Link
                href={`/search?example=${encodeURIComponent(example.briefId)}`}
                aria-current={current ? "page" : undefined}
                className={`block h-full rounded-lg border p-3 text-sm hover:border-primary focus-visible:outline-2 ${current ? "border-primary bg-primary/5" : ""}`}
              >
                <span className="block text-xs text-muted-foreground">{FAMILIES.get(example.family)?.name}</span>
                <span className="mt-1 block font-medium">{example.sentence}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function ExampleResult({ example }: { example: StoredExample }) {
  const family = FAMILIES.get(example.family);
  return (
    <article aria-labelledby="example-sentence" className="mt-12 wrap-break-word">
      <h2 id="example-sentence" className="text-2xl font-semibold tracking-tight text-balance">
        “{example.sentence}”
      </h2>
      {family && (
        <p className="mt-2 text-sm text-muted-foreground">
          {family.name}. {family.hard}.
        </p>
      )}
      <Part title="What the search understood">
        <CriteriaChips criteria={example.detail.criteria} />
      </Part>
      <Part title="Who it found">
        <RankedPeople criteria={example.detail.criteria} checked={example.detail.checked} people={example.people} />
      </Part>
      <Part title="Time and cost">
        <SearchCost latencyMs={example.latencyMs} usage={example.usage} />
        <p className="mt-2 text-sm text-muted-foreground">
          This search was run on {formatDate(example.madeAt)} with the {pipelineLabel(example.pipeline)} pipeline.{" "}
          <span className="text-xs">Commit {example.commit}</span>
        </p>
      </Part>
    </article>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10">
      <h3 className="mb-4 text-lg font-semibold">{title}</h3>
      {children}
    </section>
  );
}
