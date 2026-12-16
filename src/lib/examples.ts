import type { Kysely } from "kysely";
import { z } from "zod";
import type { Database, SiteDatabase } from "./db";
import { EvidenceSource, SearchDetail } from "./search-detail";
import { ProviderCall } from "./spend";
import type { RecordPart } from "./visible-record";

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
  pipeline: z.string(),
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
