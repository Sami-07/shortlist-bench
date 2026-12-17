import { sql, type Kysely } from "kysely";
import { z } from "zod";
import { BRIEFS } from "./briefs";
import type { Database } from "./db";

// The Method page's worked example: one person of a dev brief's answer key whose profile misses
// their newest job, which only a note tells. The site's login cannot read hidden facts, so the
// owner takes this from the database once (pnpm method:example) and it is kept in
// worked-example.json, as the examples and misses are kept in the bench schema.

export const WorkedExample = z.object({
  brief: z.object({ id: z.string(), sentence: z.string(), rule: z.unknown() }),
  answerKeySize: z.number().int().positive(),
  person: z.object({ id: z.number(), name: z.string(), headline: z.string(), location: z.string() }),
  // Hidden facts: every seat the person has held, oldest first, with the company's true industry.
  seats: z.array(
    z.object({
      function: z.string(),
      level: z.string(),
      company: z.string(),
      industry: z.string(),
      startYear: z.number(),
      endYear: z.number().nullable(),
    }),
  ),
  // The visible record's work-history rows, oldest first.
  workHistory: z.array(z.object({ title: z.string(), company: z.string(), startYear: z.number(), endYear: z.number().nullable() })),
  // The first note planned to tell of the newest seat: its plan and its chunk exactly as stored.
  note: z.object({ writtenOn: z.string(), kind: z.enum(["note", "call"]), facts: z.array(z.string()), chunk: z.string() }),
  madeAt: z.string(),
});
export type WorkedExample = z.infer<typeof WorkedExample>;

export async function makeWorkedExample(owner: Kysely<Database>, personId: number, briefId: string, now: Date): Promise<WorkedExample> {
  const brief = BRIEFS.find((known) => known.id === briefId);
  if (!brief) throw new Error(`There is no brief ${briefId}`);
  if (brief.set !== "dev") throw new Error(`Brief ${briefId} is a test brief; the worked example uses a dev brief`);

  const key = await owner.selectFrom("hidden.answer_key").select("person_id").where("brief_id", "=", briefId).execute();
  if (!key.some((row) => row.person_id === personId)) throw new Error(`Person ${personId} is not in the answer key of ${briefId}`);

  const person = await owner.selectFrom("visible.person").selectAll().where("id", "=", personId).executeTakeFirst();
  if (!person) throw new Error(`Person ${personId} has no visible record`);
  const seats = await owner
    .selectFrom("hidden.seat")
    .innerJoin("hidden.company", "hidden.company.id", "hidden.seat.company_id")
    .innerJoin("visible.company", "visible.company.id", "hidden.seat.company_id")
    .select(["hidden.seat.function", "hidden.seat.level", "visible.company.name", "hidden.company.industry", "hidden.seat.start_year", "hidden.seat.end_year"])
    .where("hidden.seat.person_id", "=", personId)
    .orderBy("hidden.seat.seq")
    .execute();
  const workHistory = await owner
    .selectFrom("visible.work_history")
    .innerJoin("visible.company", "visible.company.id", "visible.work_history.company_id")
    .select(["visible.work_history.title", "visible.company.name", "visible.work_history.start_year", "visible.work_history.end_year"])
    .where("visible.work_history.person_id", "=", personId)
    .orderBy("visible.work_history.seq")
    .execute();
  if (workHistory.length >= seats.length) throw new Error(`Person ${personId}'s profile is not stale: it shows every seat they have held`);

  const newestSeat = `seat:${seats.length}`;
  const plan = await owner
    .selectFrom("hidden.note_plan")
    .select(["seq", sql<string>`to_char(written_on, 'YYYY-MM-DD')`.as("written_on"), "kind", "facts"])
    .where("person_id", "=", personId)
    .where(sql<boolean>`${newestSeat} = any(facts)`)
    .orderBy("seq")
    .limit(1)
    .executeTakeFirst();
  if (!plan) throw new Error(`No note of person ${personId} is planned to tell of their newest seat`);
  const chunk = await owner
    .selectFrom("visible.chunk")
    .select("body")
    .where("person_id", "=", personId)
    .where("kind", "=", "note")
    .where("note_seq", "=", plan.seq)
    .executeTakeFirst();
  if (!chunk) throw new Error(`Person ${personId}'s note ${plan.seq} has not been written`);

  return WorkedExample.parse({
    brief: { id: brief.id, sentence: brief.sentence, rule: brief.rule },
    answerKeySize: key.length,
    person: { id: person.id, name: person.name, headline: person.headline, location: person.location },
    seats: seats.map((seat) => ({
      function: seat.function,
      level: seat.level,
      company: seat.name,
      industry: seat.industry,
      startYear: seat.start_year,
      endYear: seat.end_year,
    })),
    workHistory: workHistory.map((row) => ({ title: row.title, company: row.name, startYear: row.start_year, endYear: row.end_year })),
    note: { writtenOn: plan.written_on, kind: plan.kind, facts: plan.facts, chunk: chunk.body },
    madeAt: now.toISOString(),
  });
}
