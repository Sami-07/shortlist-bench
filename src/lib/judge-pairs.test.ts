import { describe, expect, it } from "vitest";
import type { PersonFacts, Seat } from "./facts";
import type { Firm } from "./firm";
import type { VisiblePerson } from "./firm-visible";
import type { Criterion } from "./funnel-criteria";
import { drawJudgeCases, evidencePlace, recordShows } from "./judge-pairs";
import type { JudgeSearch } from "./judge-searches";
import type { NoteFact, PlannedNote } from "./note-plan";
import { fixture } from "../test-helpers/test-firm";

const must = (field: Criterion["field"], ...value: string[]): Criterion => ({
  kind: ["relocation", "availability", "pay", "next_role", "past_search"].includes(field) ? "semantic" : "structured",
  field,
  value,
  mustHave: true,
});
const note = (seq: number, ...facts: NoteFact[]): PlannedNote => ({ seq, writtenOn: "2026-03-01", kind: "note", recruiter: 0, facts });

// Mei Tanaka (3) moved to her CTO job in 2022, but her profile still shows only the VP job: the
// move is in her note 1. Lars Jensen (2) works at Garnet Systems, a Series C fintech whose CRM
// record lacks its funding stage; his note 2 gives it. Amara Okafor (1) would move to Denver.
const firm: Firm = {
  ...fixture,
  people: fixture.people.map((person) => (person.id === 1 ? { ...person, relocatesTo: ["Denver"] } : person)),
  notePlans: [[note(1, { kind: "relocation" })], [note(1, { kind: "pay" }), note(2, { kind: "company", companyId: 2, attribute: "stage" })], [note(1, { kind: "seat", seat: 2 })], []],
  visible: {
    ...fixture.visible,
    people: fixture.visible.people.map((person) => (person.id === 3 ? { ...person, workHistory: person.workHistory.slice(0, 1) } : person)),
  },
};

describe("whether a person's visible record can show a criterion's truth", () => {
  it("shows a job criterion only when every job the person held is in the profile or in a stored note", () => {
    expect(recordShows(must("level", "C-level"), true, 3, firm, new Set([1]))).toBe(true);
    expect(recordShows(must("level", "C-level"), true, 3, firm, new Set())).toBe(false);
    // The missing job also hides a false criterion: the old VP job reads as current.
    expect(recordShows(must("level", "VP"), false, 3, firm, new Set())).toBe(false);
  });

  it("shows a true company detail only when the CRM or a stored note gives it, and a false one always", () => {
    expect(recordShows(must("funding_stage", "Series C"), true, 2, firm, new Set([1]))).toBe(false);
    expect(recordShows(must("funding_stage", "Series C"), true, 2, firm, new Set([1, 2]))).toBe(true);
    expect(recordShows(must("funding_stage", "Series B"), false, 2, firm, new Set())).toBe(true);
    expect(recordShows(must("ownership", "venture-backed"), true, 2, firm, new Set())).toBe(true);
  });

  it("shows a true fact only notes carry when a stored note is planned to carry it, and a false one always", () => {
    expect(recordShows(must("relocation", "Denver"), true, 1, firm, new Set([1]))).toBe(true);
    expect(recordShows(must("relocation", "Denver"), true, 1, firm, new Set())).toBe(false);
    expect(recordShows(must("relocation", "Denver"), false, 4, firm, new Set())).toBe(true);
    expect(recordShows(must("pay", "under $350k"), true, 2, firm, new Set([2]))).toBe(false);
  });

  it("always shows a past search, which has its own line in the record", () => {
    expect(recordShows(must("past_search", "finalist in a VP Sales search"), true, 4, firm, new Set())).toBe(true);
  });
});

describe("where the evidence for a criterion sits in a person's record", () => {
  it("is the notes for facts only notes carry, and past-search lines for past searches", () => {
    expect(evidencePlace(must("relocation", "Denver"), 1, firm)).toBe("notes");
    expect(evidencePlace(must("pay", "under $350k"), 4, firm)).toBe("notes");
    expect(evidencePlace(must("past_search", "finalist in a VP Sales search"), 4, firm)).toBe("past_search");
  });

  it("is the notes for a job only a note gives, or a company detail only a note gives, and the profile otherwise", () => {
    expect(evidencePlace(must("level", "C-level"), 3, firm)).toBe("notes");
    expect(evidencePlace(must("level", "VP"), 3, firm)).toBe("profile");
    expect(evidencePlace(must("funding_stage", "Series C"), 2, firm)).toBe("notes");
    expect(evidencePlace(must("industry", "fintech"), 2, firm)).toBe("profile");
  });
});

// Company 1 is a Series B fintech, company 2 a Series C fintech, company 4 a Seed martech.
const seat = (level: Seat["level"], companyId: number, startYear: number, endYear: number | null): Seat => ({ function: "Sales", level, companyId, startYear, endYear });
const personOf = (id: number, seats: Seat[], shownSeats = seats.length): { person: PersonFacts; visible: VisiblePerson } => ({
  person: { id, seats, location: "New York", relocatesTo: [], availability: "settled", payFromK: 300, wantsNext: { function: "Sales", level: "VP" }, candidacies: [] },
  visible: {
    id,
    name: `Person ${id}`,
    headline: "",
    location: "New York",
    workHistory: seats.slice(0, shownSeats).map((held) => ({ companyId: held.companyId, title: held.level, startYear: held.startYear, endYear: held.endYear })),
    pastSearches: [],
  },
});
const firmOf = (people: { person: PersonFacts; visible: VisiblePerson }[]): Firm => ({
  ...fixture,
  people: people.map((entry) => entry.person),
  notePlans: people.map(() => []),
  visible: { ...fixture.visible, people: people.map((entry) => entry.visible) },
});
const vpAtFintech: JudgeSearch = { id: "J0", family: 5, sentence: "VPs at fintech companies", criteria: [must("level", "VP"), must("industry", "fintech")], rule: {} };

describe("drawing people for the judge check", () => {
  const people = firmOf([
    personOf(1, [seat("VP", 4, 2018, null)]),
    personOf(2, [seat("Director", 1, 2016, null)]),
    personOf(3, [seat("VP", 2, 2020, null)]),
    personOf(4, [seat("Director", 4, 2021, null)]),
    personOf(5, [seat("VP", 4, 2015, 2019)]),
    personOf(6, [seat("VP", 4, 2012, 2020), seat("Director", 4, 2020, null)], 1),
    personOf(7, [seat("Director", 2, 2019, null)]),
  ]);
  const noNotes = new Map<number, Set<number>>();

  it("takes for each criterion people who fail only it and people who meet only it, so each is as often true as false", () => {
    const cases = drawJudgeCases([vpAtFintech], people, noNotes, 1);

    // 1 and 5 are VPs outside fintech; 2 and 7 fintech directors. 3 meets both, 4 neither, and 6,
    // once a VP outside fintech, has a profile that lacks his newest job.
    expect(cases).toHaveLength(2);
    expect(cases.map((drawn) => drawn.truth).toSorted()).toEqual([
      [false, true],
      [true, false],
    ]);
    expect(cases.every((drawn) => [1, 5].includes(drawn.personId) !== drawn.truth[1])).toBe(true);
  });

  it("draws the same people every time, and all of a kind when it has fewer than asked", () => {
    const first = drawJudgeCases([vpAtFintech], people, noNotes, 3);

    expect(first.map((drawn) => drawn.personId).toSorted()).toEqual([1, 2, 5, 7]);
    expect(drawJudgeCases([vpAtFintech], people, noNotes, 3)).toEqual(first);
  });
});
