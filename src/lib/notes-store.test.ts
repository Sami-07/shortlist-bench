import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import type { Database } from "./db";
import { generateFirm, writeFirm } from "./firm";
import { saveNotes } from "./notes-store";
import { openTestDatabase } from "../test-helpers/test-database";

const firm40 = generateFirm({ seed: 1, size: 40, briefs: BRIEFS });
const textsFor = (personId: number) =>
  (firm40.notePlans[personId - 1] ?? []).map((note) => ({ seq: note.seq, text: `Note ${note.seq} about person ${personId}.` }));

async function noteBodies(db: Kysely<Database>) {
  return db
    .selectFrom("visible.chunk")
    .select(["person_id", "note_seq", "body"])
    .where("kind", "=", "note")
    .orderBy("person_id")
    .orderBy("note_seq")
    .execute();
}

describe("saved notes", () => {
  let db: Kysely<Database>;
  beforeEach(async () => {
    db = await openTestDatabase();
    await writeFirm(db, firm40, BRIEFS);
  });
  afterEach(async () => {
    await db.destroy();
  });

  it("are stored once each, as a chunk that starts with the person, current title, kind and date", async () => {
    await saveNotes(db, firm40, 5, textsFor(5));

    const plan = firm40.notePlans[4] ?? [];
    const person = firm40.visible.people[4];
    const title = person?.workHistory.at(-1)?.title;
    const kindLabel = (kind: "note" | "call") => (kind === "call" ? "call summary" : "note");
    expect(await noteBodies(db)).toEqual(
      plan.map((note) => ({
        person_id: 5,
        note_seq: note.seq,
        body: `${person?.name} · ${title} · ${kindLabel(note.kind)} · ${note.writtenOn}\nNote ${note.seq} about person 5.`,
      })),
    );
  });

  it("replace the person's earlier notes, and nobody else's", async () => {
    await saveNotes(db, firm40, 5, textsFor(5));
    await saveNotes(db, firm40, 6, textsFor(6));
    await saveNotes(db, firm40, 5, textsFor(5).map((note) => ({ ...note, text: "Rewritten." })));

    const bodies = await noteBodies(db);
    expect(bodies.filter((row) => row.person_id === 5).every((row) => row.body.endsWith("\nRewritten."))).toBe(true);
    expect(bodies.filter((row) => row.person_id === 6)).toHaveLength(textsFor(6).length);
  });

  it("survive writing the same firm40 again, as pnpm generate does", async () => {
    await saveNotes(db, firm40, 5, textsFor(5));
    const before = await noteBodies(db);

    await writeFirm(db, firm40, BRIEFS);

    expect(await noteBodies(db)).toEqual(before);
    const { rows } = await sql<{ count: number }>`select count(*)::int as count from visible.chunk where kind = 'profile'`.execute(db);
    expect(rows[0]?.count).toBe(40);
  });

  it("stop a firm40 being written that would make them wrong: another seed, too few people or a changed note plan", async () => {
    await saveNotes(db, firm40, 30, textsFor(30));
    const before = await noteBodies(db);

    await expect(writeFirm(db, generateFirm({ seed: 2, size: 40, briefs: BRIEFS }), BRIEFS)).rejects.toThrow("paid notes");
    await expect(writeFirm(db, generateFirm({ seed: 1, size: 20, briefs: BRIEFS }), BRIEFS)).rejects.toThrow("paid notes");
    const otherRecruiter = (plan: (typeof firm40.notePlans)[number]) =>
      plan.map((note) => ({ ...note, recruiter: (note.recruiter + 1) % 6 }));
    const changed = { ...firm40, notePlans: firm40.notePlans.map((plan, i) => (i === 29 ? otherRecruiter(plan) : plan)) };
    await expect(writeFirm(db, changed, BRIEFS)).rejects.toThrow("paid notes");

    expect(await noteBodies(db)).toEqual(before);
  });
});
