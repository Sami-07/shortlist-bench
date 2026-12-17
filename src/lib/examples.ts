import type { Kysely } from "kysely";
import { z } from "zod";
import { DEPTH, WARM_UP_QUERY, WARM_UP_REVIEW } from "./bench";
import type { Brief } from "./briefs";
import type { Database, PipelineDatabase, SiteDatabase } from "./db";
import { REVIEWS } from "./full-funnel";
import { formatLatency } from "./format";
import { search, type SearchDeps } from "./pipelines";
import { EvidenceSource, SearchDetail, type CheckedPerson } from "./search-detail";
import { ProviderCall, usd } from "./spend";
import { readRecords, type RecordPart } from "./visible-record";

// One part of a person's visible record exactly as the criteria check read it (src/lib/visible-record.ts).
const StoredPart = z.object({ id: z.string(), evidence: EvidenceSource, heading: z.string(), text: z.string() }) satisfies z.ZodType<RecordPart>;

// A person the page shows: their name and headline for the result list, and their whole visible
// record for when they are opened.
export const ShownPerson = z.object({ personId: z.number(), name: z.string(), headline: z.string(), parts: z.array(StoredPart) });
export type ShownPerson = z.infer<typeof ShownPerson>;

// A search made ahead of time from a real run, with everything the Search page shows, because the
// site's login can read only stored runs. It holds no hidden facts: the brief's rule and answer
// key are left out, and records come through the pipeline login.
export const StoredExample = z.object({
  briefId: z.string(),
  family: z.number(),
  sentence: z.string(),
  // Only the full funnel on Haiku checks people against the criteria, which is what the page shows.
  pipeline: z.literal("full_funnel_haiku"),
  detail: SearchDetail,
  // The people shown, in the order of the search's final ranking.
  people: z.array(ShownPerson),
  latencyMs: z.number(),
  // Every paid call the search made.
  usage: z.array(ProviderCall),
  madeAt: z.iso.datetime(),
  commit: z.string(),
});
export type StoredExample = z.infer<typeof StoredExample>;

// How many people of an example's ranking the page shows.
export const SHOWN_PEOPLE = 20;

// The first people of the final ranking, with their records exactly as the criteria check read
// them. Read through the pipeline's login, which cannot read hidden facts.
export async function showPeople(pipeline: Kysely<PipelineDatabase>, checked: CheckedPerson[]): Promise<ShownPerson[]> {
  const ids = checked
    .toSorted((a, b) => a.rank - b.rank)
    .slice(0, SHOWN_PEOPLE)
    .map((person) => person.personId);
  if (ids.length === 0) return [];
  const records = await readRecords(pipeline, ids);
  const people = await pipeline.selectFrom("visible.person").select(["id", "headline"]).where("id", "in", ids).execute();
  return ids.map((personId) => {
    const record = records.get(personId);
    const headline = people.find((person) => person.id === personId)?.headline;
    if (!record || headline === undefined) throw new Error(`Person ${personId} has no visible record`);
    return { personId, name: record.name, headline, parts: record.parts };
  });
}

export async function readExamples(site: Kysely<SiteDatabase>): Promise<StoredExample[]> {
  const rows = await site.selectFrom("bench.example").select("example").orderBy("position").execute();
  return rows.map((row) => StoredExample.parse(row.example));
}

// Replaces every stored example with these, in one transaction, so the page shows either the old
// set or the new one and never a mix.
export async function replaceExamples(owner: Kysely<Database>, examples: StoredExample[]): Promise<void> {
  await owner.transaction().execute(async (trx) => {
    await trx.deleteFrom("bench.example").execute();
    await trx
      .insertInto("bench.example")
      .values(examples.map((example, position) => ({ brief_id: example.briefId, position, example: JSON.stringify(StoredExample.parse(example)) })))
      .execute();
  });
}

// The dev briefs the Search page shows, one from each family.
export const EXAMPLE_BRIEFS = ["D1", "D3", "D5", "D7", "D8", "D9"];

// Runs each brief's sentence through the full funnel on Haiku, as the benchmark does, snapshots the
// people it shows, and saves the set in place of the stored one. A search that fails, or a check
// that failed for anyone, stops it before it spends more, and nothing is saved, so the page keeps
// the set it had. Only the brief's id, family and sentence are kept: its rule, which reads hidden
// facts, never is.
export async function makeExamples(
  { owner, pipeline, searchDeps }: { owner: Kysely<Database>; pipeline: Kysely<PipelineDatabase>; searchDeps: SearchDeps },
  { briefs, commit, madeAt }: { briefs: Brief[]; commit: string; madeAt: Date },
  log: (line: string) => void,
): Promise<StoredExample[]> {
  // Each example names the commit it was made from, so the code that made it must be committed.
  if (commit.endsWith("-dirty")) throw new Error("The working tree has uncommitted changes: commit them, or set them aside, before making examples");
  // One untimed search first, as the benchmark does, so the first example's time does not include
  // opening the connection or reading tables from disk. It checks one person.
  const warmUp = await search(pipeline, { pipeline: "full_funnel_haiku", query: WARM_UP_QUERY, limit: DEPTH, review: WARM_UP_REVIEW }, searchDeps);
  log(`Warmed up with one untimed search, costing ${usd(warmUp.usage.costUsd)}.`);
  const examples: StoredExample[] = [];
  let spentUsd = 0;
  for (const [i, brief] of briefs.entries()) {
    const result = await search(pipeline, { pipeline: "full_funnel_haiku", query: brief.sentence, limit: DEPTH, review: REVIEWS.fixed }, searchDeps).catch((error: unknown) => {
      throw new Error(`The search for ${brief.id} failed, so no example was saved`, { cause: error });
    });
    if (!result.detail) throw new Error(`The search for ${brief.id} returned no criteria check`);
    // A refusal or a reply cut off is how the model behaved, and the page shows it. A failed check
    // is an error on our side or the provider's, which the page must not show as the search's result.
    const failed = result.detail.checked.filter((person) => person.outcome === "failed");
    if (failed.length > 0) {
      throw new Error(`The criteria check failed for ${failed.length} people of ${brief.id} (${failed[0]?.problem}), so no example was saved`);
    }
    const people = await showPeople(pipeline, result.detail.checked);
    examples.push({
      briefId: brief.id,
      family: brief.family,
      sentence: brief.sentence,
      pipeline: "full_funnel_haiku",
      detail: result.detail,
      people,
      latencyMs: result.latencyMs,
      usage: result.usage.calls,
      madeAt: madeAt.toISOString(),
      commit,
    });
    spentUsd += result.usage.costUsd;
    const done = i + 1;
    log(
      `${brief.id} (${done} of ${briefs.length}): ${result.detail.checked.length} people checked in ${formatLatency(result.latencyMs)}, ` +
        `cost ${usd(result.usage.costUsd)}; spent ${usd(spentUsd)} so far, projected ${usd((spentUsd / done) * briefs.length)} for all ${briefs.length}`,
    );
  }
  await replaceExamples(owner, examples);
  return examples;
}
