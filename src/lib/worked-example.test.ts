import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import type { Database } from "./db";
import { writeFirm } from "./firm";
import { saveNotes } from "./notes-store";
import { openTestDatabases } from "../test-helpers/test-database";
import { fixture } from "../test-helpers/test-firm";
import stored from "./worked-example.json";
import { makeWorkedExample, WorkedExample } from "./worked-example";

const MEI = 3;
const NOW = new Date("2026-12-17T08:00:00Z");
const MOVE_NOTE = "Mei moved over to Kestrel Labs last year to run eng as VP.";

// Mei's profile is stale: she is now VP Engineering at Kestrel Labs, here a logistics company, so
// she is in D7's answer key, and only a call summary tells of the job.
const firm = structuredClone(fixture);
const [kestrel, kestrelShown, mei, meiShown] = [firm.companies[0], firm.visible.companies[0], firm.people[MEI - 1], firm.visible.people[MEI - 1]];
if (!kestrel || !kestrelShown || !mei || !meiShown) throw new Error("The fixture has no Kestrel Labs or no Mei");
kestrel.industry = "logistics";
kestrelShown.industry = "logistics";
mei.seats = [
  { function: "Engineering", level: "C-level", companyId: 3, startYear: 2015, endYear: 2019 },
  { function: "Engineering", level: "VP", companyId: 1, startYear: 2019, endYear: null },
];
meiShown.workHistory = [{ companyId: 3, title: "CTO", startYear: 2015, endYear: null }];
firm.notePlans[MEI - 1] = [{ seq: 1, writtenOn: "2020-02-03", kind: "call", recruiter: 0, facts: [{ kind: "seat", seat: 2 }] }];

describe("the Method page's worked example", () => {
  let owner: Kysely<Database>;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ owner, close } = await openTestDatabases());
  });
  afterEach(async () => {
    await close();
  });

  it("follows a person of a dev brief's answer key from hidden seats to the note that tells of the newest", async () => {
    await writeFirm(owner, firm, BRIEFS);
    await saveNotes(owner, firm, MEI, [{ seq: 1, text: MOVE_NOTE }]);
    const example = await makeWorkedExample(owner, MEI, "D7", NOW);

    expect(example.answerKeySize).toBe(1);
    expect(example.person).toEqual({ id: MEI, name: "Mei Tanaka", headline: "CTO at Ochre Works", location: "New York" });
    expect(example.seats.map((seat) => `${seat.level} ${seat.company} ${seat.industry} ${seat.endYear ?? "now"}`)).toEqual([
      "C-level Ochre Works healthtech 2019",
      "VP Kestrel Labs logistics now",
    ]);
    expect(example.workHistory).toEqual([{ title: "CTO", company: "Ochre Works", startYear: 2015, endYear: null }]);
    expect(example.note).toEqual({ writtenOn: "2020-02-03", kind: "call", facts: ["seat:2"], chunk: expect.stringContaining(MOVE_NOTE) });
  });

  it("takes the first note that tells of the newest seat, however the plan was stored", async () => {
    const twice = structuredClone(firm);
    twice.notePlans[MEI - 1] = [
      { seq: 2, writtenOn: "2021-05-06", kind: "note", recruiter: 0, facts: [{ kind: "seat", seat: 2 }] },
      { seq: 1, writtenOn: "2020-02-03", kind: "call", recruiter: 0, facts: [{ kind: "seat", seat: 2 }] },
    ];
    await writeFirm(owner, twice, BRIEFS);
    await saveNotes(owner, twice, MEI, [
      { seq: 1, text: MOVE_NOTE },
      { seq: 2, text: "Mei still VP eng at Kestrel Labs." },
    ]);
    expect((await makeWorkedExample(owner, MEI, "D7", NOW)).note.writtenOn).toBe("2020-02-03");
  });

  it("refuses a test brief, someone outside the answer key and a profile that is not stale", async () => {
    const current = structuredClone(firm);
    current.visible.people[MEI - 1]?.workHistory.push({ companyId: 1, title: "VP Engineering", startYear: 2019, endYear: null });
    await writeFirm(owner, current, BRIEFS);

    await expect(makeWorkedExample(owner, MEI, "T1", NOW)).rejects.toThrow("is a test brief");
    await expect(makeWorkedExample(owner, 1, "D7", NOW)).rejects.toThrow("is not in the answer key of D7");
    await expect(makeWorkedExample(owner, MEI, "D7", NOW)).rejects.toThrow("profile is not stale");
  });

  // The stored example is a snapshot of the database, so it must change when the brief does, and
  // it must still tell the story the page tells.
  it("keeps the brief the code has, and a stale profile whose newest seat only the note gives", () => {
    const example = WorkedExample.parse(stored);
    const brief = BRIEFS.find((known) => known.id === example.brief.id);
    expect(brief?.set).toBe("dev");
    expect(example.brief).toEqual({ id: brief?.id, sentence: brief?.sentence, rule: brief?.rule });

    const newest = example.seats.at(-1);
    expect(example.workHistory.length).toBeLessThan(example.seats.length);
    expect(example.workHistory.map((row) => row.company)).not.toContain(newest?.company);
    expect(example.note.facts).toContain(`seat:${example.seats.length}`);
    expect(example.note.chunk.startsWith(`${example.person.name} · `)).toBe(true);
    expect(example.note.chunk).toContain(newest?.company);
    expect(Number.isNaN(Date.parse(example.madeAt))).toBe(false);
  });
});
