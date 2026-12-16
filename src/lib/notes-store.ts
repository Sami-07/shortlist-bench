import type { Kysely } from "kysely";
import { retryOnLostConnection, type Database } from "./db";
import type { Firm } from "./firm";
import type { WrittenNote } from "./notes-write-check";

const INSERT_BATCH = 1000;

// A person's note chunks. Each note is stored once, as its chunk: a context line (person, current
// title, kind, date) and then the note, so a note that only says "she" still matches searches
// for the person.
export function noteChunks(firm: Firm, personId: number, notes: WrittenNote[]) {
  const person = firm.visible.people[personId - 1];
  const plan = firm.notePlans[personId - 1];
  if (!person || !plan) throw new Error(`Person ${personId} is not in the firm`);
  const title = person.workHistory.at(-1)?.title ?? "";
  return notes.map((note) => {
    const planned = plan.find((entry) => entry.seq === note.seq);
    if (!planned) throw new Error(`Person ${personId} has no planned note ${note.seq}`);
    const kind = planned.kind === "call" ? "call summary" : "note";
    return {
      person_id: personId,
      kind: "note" as const,
      note_seq: note.seq,
      body: `${person.name} · ${title} · ${kind} · ${planned.writtenOn}\n${note.text}`,
    };
  });
}

// Replaces a person's note chunks with these notes, and touches no one else's.
export async function saveNotes(db: Kysely<Database>, firm: Firm, personId: number, notes: WrittenNote[]): Promise<void> {
  const rows = noteChunks(firm, personId, notes);
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom("visible.chunk").where("person_id", "=", personId).where("kind", "=", "note").execute();
    if (rows.length > 0) await trx.insertInto("visible.chunk").values(rows).execute();
  });
}

// The bodies of the note chunks stored for these people, in note order. Each batch is read again
// over a dropped connection.
export async function storedNoteBodies(
  db: Kysely<Database>,
  personIds: number[],
  sleep: (ms: number) => Promise<void>,
): Promise<Map<number, string[]>> {
  const stored = new Map<number, string[]>();
  for (let i = 0; i < personIds.length; i += INSERT_BATCH) {
    const batch = personIds.slice(i, i + INSERT_BATCH);
    const rows = await retryOnLostConnection(
      () =>
        db
          .selectFrom("visible.chunk")
          .select(["person_id", "body"])
          .where("kind", "=", "note")
          .where("person_id", "in", batch)
          .orderBy("person_id")
          .orderBy("note_seq")
          .execute(),
      sleep,
    );
    for (const row of rows) stored.set(row.person_id, [...(stored.get(row.person_id) ?? []), row.body]);
  }
  return stored;
}

// Notes are written for the sample first and then for everyone else, so the order of chunk ids
// would show who was in the sample. Once a run has covered everyone, the note chunks are stored
// again, unchanged, in person order. Returns whether anything moved.
export async function storeInPersonOrder(db: Kysely<Database>): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const rows = await trx
      .selectFrom("visible.chunk")
      .select(["person_id", "note_seq", "body"])
      .where("kind", "=", "note")
      .orderBy("id")
      .execute();
    const position = (row: (typeof rows)[number]) => row.person_id * 100 + (row.note_seq ?? 0);
    if (rows.every((row, i) => i === 0 || position(rows[i - 1] ?? row) < position(row))) return false;
    rows.sort((a, b) => position(a) - position(b));
    await trx.deleteFrom("visible.chunk").where("kind", "=", "note").execute();
    for (let i = 0; i < rows.length; i += INSERT_BATCH) {
      await trx
        .insertInto("visible.chunk")
        .values(rows.slice(i, i + INSERT_BATCH).map((row) => ({ ...row, kind: "note" as const })))
        .execute();
    }
    return true;
  });
}
