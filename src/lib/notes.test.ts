import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answerKey, BRIEFS } from "./briefs";
import type { Database } from "./db";
import { FULL_SIZE, generateFirm, writeFirm } from "./firm";
import { CITIES } from "./facts";
import { CITY_POINTERS, notesInput, notesPrompt, notesSample, saveNotes } from "./notes";
import { openTestDatabase } from "./test-database";

const firm = generateFirm({ seed: 1, size: 40, briefs: BRIEFS });

const textsFor = (personId: number) =>
  (firm.notePlans[personId - 1] ?? []).map((note) => ({ seq: note.seq, text: `Note ${note.seq} about person ${personId}.` }));

async function noteBodies(db: Kysely<Database>) {
  return db.selectFrom("visible.chunk").select(["person_id", "note_seq", "body"]).where("kind", "=", "note").orderBy("person_id").orderBy("note_seq").execute();
}

describe("saved notes", () => {
  let db: Kysely<Database>;
  beforeEach(async () => {
    db = await openTestDatabase();
    await writeFirm(db, firm, BRIEFS);
  });
  afterEach(async () => {
    await db.destroy();
  });

  it("are stored once each, as a chunk that starts with the person, current title, kind and date", async () => {
    await saveNotes(db, firm, 5, textsFor(5));

    const plan = firm.notePlans[4] ?? [];
    const person = firm.visible.people[4];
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
    await saveNotes(db, firm, 5, textsFor(5));
    await saveNotes(db, firm, 6, textsFor(6));
    await saveNotes(db, firm, 5, textsFor(5).map((note) => ({ ...note, text: "Rewritten." })));

    const bodies = await noteBodies(db);
    expect(bodies.filter((row) => row.person_id === 5).every((row) => row.body.endsWith("\nRewritten."))).toBe(true);
    expect(bodies.filter((row) => row.person_id === 6)).toHaveLength(textsFor(6).length);
  });

  it("survive writing the same firm again, as pnpm generate does", async () => {
    await saveNotes(db, firm, 5, textsFor(5));
    const before = await noteBodies(db);

    await writeFirm(db, firm, BRIEFS);

    expect(await noteBodies(db)).toEqual(before);
    const { rows } = await sql<{ count: number }>`select count(*)::int as count from visible.chunk where kind = 'profile'`.execute(db);
    expect(rows[0]?.count).toBe(40);
  });

  it("stop a firm being written that would make them wrong: another seed, too few people or a changed note plan", async () => {
    await saveNotes(db, firm, 30, textsFor(30));
    const before = await noteBodies(db);

    await expect(writeFirm(db, generateFirm({ seed: 2, size: 40, briefs: BRIEFS }), BRIEFS)).rejects.toThrow("paid notes");
    await expect(writeFirm(db, generateFirm({ seed: 1, size: 20, briefs: BRIEFS }), BRIEFS)).rejects.toThrow("paid notes");
    const changed = { ...firm, notePlans: firm.notePlans.map((plan, i) => (i === 29 ? plan.map((note) => ({ ...note, recruiter: (note.recruiter + 1) % 6 })) : plan)) };
    await expect(writeFirm(db, changed, BRIEFS)).rejects.toThrow("paid notes");

    expect(await noteBodies(db)).toEqual(before);
  });
});

describe("the notes prompt", () => {
  const people = firm.people.map((person) => ({ person, input: notesInput(firm, person.id), prompt: notesPrompt(notesInput(firm, person.id)) }));

  it("asks for each planned note with its date, kind and recruiter, and the rule against adding facts", () => {
    for (const { person, prompt } of people) {
      for (const note of firm.notePlans[person.id - 1] ?? []) {
        expect(prompt.user).toContain(`Date: ${note.writtenOn}`);
      }
    }
    const { input, prompt } = people[4] ?? people[0];
    expect(prompt.user).toContain("Camille Volkova");
    expect(input.notes.map((note) => note.recruiter.name)).toEqual(["Tom Okafor-Hale", "Ravi Menon-Clarke", "Jules Carrow"]);
    expect(prompt.user).toContain("Ravi Menon-Clarke");
    expect(prompt.user).toContain("summary of a phone call");
    expect(prompt.system).toContain("Never add a fact of these kinds");
    expect(prompt.system).toContain("json");
  });

  it("carries each planned fact: Camille's earlier seat, availability, pay and the seat she wants next", () => {
    const prompt = people[4]?.prompt.user ?? "";
    expect(prompt).toMatch(/Director of Customer Success.*Rowanleigh Track.*2024/);
    expect(prompt).toContain("2024");
    expect(prompt).toContain("not looking");
    expect(prompt).toMatch(/Expected pay\. .*(\$2[0-4][05]k|two-[a-z-]+|two hundred|\b2[0-4][05]\b)/);
    expect(prompt).toContain("Senior Director of Customer Success");
  });

  it("names no city, company or year that the person's planned notes do not carry", () => {
    for (const { person, input, prompt } of people) {
      const cities = new Set(input.notes.flatMap((note) => note.facts.flatMap((fact) => (fact.kind === "relocation" ? fact.cities : []))));
      for (const city of CITIES) {
        if (!cities.has(city)) expect(prompt.user, `person ${person.id}`).not.toContain(city);
      }
      const companies = new Set(input.notes.flatMap((note) => note.facts.flatMap((fact) => ("company" in fact ? [fact.company] : []))));
      for (const company of firm.visible.companies) {
        if (!companies.has(company.name)) expect(prompt.user, `person ${person.id}`).not.toContain(company.name);
      }
      const years = new Set(
        input.notes.flatMap((note) => [
          note.writtenOn.slice(0, 4),
          ...note.facts.flatMap((fact) => (fact.kind === "seat" ? [String(fact.startYear), String(fact.endYear)] : fact.kind === "candidacy" ? [String(fact.year)] : [])),
        ]),
      );
      for (const year of prompt.user.match(/\b(19|20)\d\d\b/g) ?? []) expect(years, `person ${person.id}`).toContain(year);
    }
  });
});

describe("how notes word their facts", () => {
  const full = generateFirm({ seed: 1, size: 3000, briefs: BRIEFS });
  const inputs = full.people.map((person) => notesInput(full, person.id));
  const notes = inputs.flatMap((input) => input.notes);
  const facts = notes.flatMap((note) => note.facts);

  it("says about a third of facts plainly and the rest in other words, each with its own instruction", () => {
    const plain = facts.filter((fact) => fact.say === "plain").length / facts.length;
    expect(plain).toBeGreaterThan(0.3);
    expect(plain).toBeLessThan(0.37);
    const indirect = facts.filter((fact) => fact.say === "indirect");
    expect(new Set(indirect.filter((fact) => fact.kind === "availability").map((fact) => fact.how)).size).toBeGreaterThanOrEqual(6);
    expect(new Set(indirect.filter((fact) => fact.kind === "relocation").map((fact) => fact.how)).size).toBeGreaterThan(20);
  });

  it("decides the wording the same way every time, from the seed alone", () => {
    const again = generateFirm({ seed: 1, size: 40, briefs: BRIEFS });
    expect(notesInput(again, 17)).toEqual(inputs[16]);
    const other = generateFirm({ seed: 2, size: 40, briefs: BRIEFS });
    const says = (firmToRead: typeof full) =>
      firmToRead.people.flatMap((person) => notesInput(firmToRead, person.id).notes.flatMap((note) => note.facts.map((fact) => fact.say)));
    expect(says(other)).not.toEqual(says(again));
  });

  it("gives each note its own small-talk topic or none, and no topic reaches 5% of notes", () => {
    const topics = new Map<string, number>();
    for (const note of notes) topics.set(note.smallTalk ?? "none", (topics.get(note.smallTalk ?? "none") ?? 0) + 1);
    const none = topics.get("none") ?? 0;
    topics.delete("none");
    expect(none / notes.length).toBeGreaterThan(0.15);
    expect(Math.max(...topics.values()) / notes.length).toBeLessThan(0.05);
  });

  it("points at a relocation city by a name that no other city shares", () => {
    for (const city of CITIES) {
      for (const pointer of CITY_POINTERS[city]) {
        const others = CITIES.filter((other) => other !== city).flatMap((other) => [other, ...CITY_POINTERS[other]]);
        expect(others.filter((other) => other.toLowerCase().includes(pointer.replace(/^the /, "").toLowerCase())), `${city}: ${pointer}`).toEqual([]);
      }
    }
    const indirect = facts.filter((fact) => fact.kind === "relocation" && fact.say === "indirect");
    for (const fact of indirect) {
      if (fact.kind !== "relocation") continue;
      for (const city of CITIES) if (!fact.cities.includes(city)) expect(fact.how).not.toContain(city);
    }
  });
});

describe("the notes sample", () => {
  const full = generateFirm({ seed: 1, size: FULL_SIZE, briefs: BRIEFS });
  const sample = notesSample(full, BRIEFS);

  it("is 200 different people", () => {
    expect(new Set(sample).size).toBe(200);
  });

  it("starts with D1's six lowest-id matches and four lowest-id near-misses, each breaking a different condition", () => {
    expect(sample.slice(0, 10)).toEqual([58, 1646, 1733, 3473, 3867, 4015, 951, 953, 2033, 8033]);
    const broken = sample.slice(6, 10).map((id) => full.plants.find((plant) => plant.personId === id)?.broken);
    expect(broken).toEqual(["function", "level", "years", "industry"]);
  });

  it("gives every dev brief six people from its answer key, then fills up with the lowest unused ids", () => {
    for (const brief of BRIEFS.filter((entry) => entry.set === "dev")) {
      const key = new Set(answerKey(brief.rule, full));
      expect(sample.filter((id) => key.has(id)).length, brief.id).toBeGreaterThanOrEqual(6);
    }
    expect(sample.slice(100, 105)).toEqual([1, 2, 3, 4, 5]);
    expect(sample).not.toContain(104);
    expect(sample.at(-1)).toBe(103);
  });
});
