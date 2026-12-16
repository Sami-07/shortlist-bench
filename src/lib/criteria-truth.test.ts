import { describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import { criteriaTruth, factAgreement, truthFacts } from "./criteria-truth";
import type { PersonFacts, Seat } from "./facts";
import type { Criterion } from "./funnel-criteria";
import type { CheckedPerson, CriterionResult } from "./search-detail";
import { fixture } from "./test-firm";

const facts = truthFacts(fixture);
const person = (seats: Seat[], relocatesTo: PersonFacts["relocatesTo"] = []): PersonFacts => ({
  id: 99,
  seats,
  location: "New York",
  relocatesTo,
  availability: "open",
  payFromK: 300,
  wantsNext: { function: "Sales", level: "VP" },
  candidacies: [],
});
const must = (field: Criterion["field"], ...value: string[]): Criterion => ({ kind: "structured", field, value, mustHave: true });
const d3 = BRIEFS.find((brief) => brief.id === "D3");
if (!d3) throw new Error("Brief D3 is missing");

// Company 1 is a Series B fintech, company 2 a Series C fintech, company 4 a Seed martech.
describe("the truth of a person's criteria", () => {
  it("judges the seat criteria together against a job that meets every must-have one", () => {
    const criteria = [must("level", "VP"), must("industry", "fintech"), { ...must("funding_stage", "Series B"), mustHave: false }];
    const seats: Seat[] = [
      { function: "Sales", level: "VP", companyId: 4, startYear: 2012, endYear: 2016 },
      { function: "Sales", level: "VP", companyId: 2, startYear: 2016, endYear: 2020 },
      { function: "Sales", level: "Director", companyId: 1, startYear: 2020, endYear: null },
    ];

    // A VP at a fintech, but the Series B fintech was a different job.
    expect(criteriaTruth(criteria, person(seats), d3.rule, facts)).toEqual([true, true, false]);
  });

  it("judges them against the closest jobs when none meets them all, and cannot tell where those disagree", () => {
    const criteria = [must("level", "VP"), must("industry", "fintech"), must("years", "current")];
    const vpAtMartech: Seat = { function: "Sales", level: "VP", companyId: 4, startYear: 2012, endYear: 2016 };
    const directorAtFintech: Seat = { function: "Sales", level: "Director", companyId: 1, startYear: 2016, endYear: 2020 };
    const vpAtFintech: Seat = { function: "Sales", level: "VP", companyId: 1, startYear: 2012, endYear: 2016 };
    const now: Seat = { function: "Sales", level: "Director", companyId: 4, startYear: 2016, endYear: null };

    // Was a VP at a fintech, but not now.
    expect(criteriaTruth(criteria, person([vpAtFintech, now]), d3.rule, facts)).toEqual([true, true, false]);
    expect(criteriaTruth(criteria, person([vpAtMartech, directorAtFintech]), d3.rule, facts)).toEqual([null, null, false]);
  });

  it("judges the other criteria by the brief's own condition of the same kind, or not at all", () => {
    const criteria: Criterion[] = [
      { kind: "semantic", field: "relocation", value: ["Singapore"], mustHave: true },
      { kind: "semantic", field: "pay", value: ["under $250k"], mustHave: true },
    ];
    const seats: Seat[] = [{ function: "Sales", level: "VP", companyId: 4, startYear: 2018, endYear: null }];

    expect(criteriaTruth(criteria, person(seats, ["Singapore"]), d3.rule, facts)).toEqual([true, null]);
    expect(criteriaTruth(criteria, person(seats, ["London"]), d3.rule, facts)).toEqual([false, null]);
  });
});

describe("the check's agreement with the hidden facts", () => {
  it("counts verdicts against known truth by field, leaving out unknown truth and people not checked", () => {
    const criteria = [must("level", "VP"), must("industry", "fintech")];
    const result = (pass: boolean): CriterionResult => ({ pass, quote: null, source: null, partId: null, unproven: false });
    const checked = (personId: number, outcome: CheckedPerson["outcome"], passes: boolean[]): CheckedPerson => ({
      personId,
      rank: personId,
      rerankScore: 0.5,
      outcome,
      problem: null,
      results: passes.map(result),
      passesMustHaves: false,
    });
    const detail = {
      criteria,
      lanes: { structured: [], notes: [] },
      checked: [checked(1, "checked", [true, false]), checked(2, "checked", [true, true]), checked(3, "refused", [])],
    };
    const truth = [
      { personId: 1, truth: [true, true] },
      { personId: 2, truth: [false, null] },
      { personId: 3, truth: [true, true] },
    ];

    expect(factAgreement(detail, truth)).toEqual([
      { field: "level", scored: 2, agree: 1, falsePass: 1, falseFail: 0, unscored: 0 },
      { field: "industry", scored: 1, agree: 0, falsePass: 0, falseFail: 1, unscored: 1 },
    ]);
  });
});
