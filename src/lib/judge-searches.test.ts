import { describe, expect, it } from "vitest";
import { criteriaTruth, truthFacts } from "./criteria-truth";
import { JUDGE_SEARCHES } from "./judge-searches";
import { fixture } from "../test-helpers/test-firm";

describe("the judge check's own searches", () => {
  it("have unique ids and three must-have criteria each", () => {
    expect(new Set(JUDGE_SEARCHES.map((search) => search.id)).size).toBe(JUDGE_SEARCHES.length);
    for (const search of JUDGE_SEARCHES) {
      expect(search.criteria.map((criterion) => criterion.mustHave)).toEqual([true, true, true]);
    }
  });

  it("give every criterion that is not about a job a condition to judge it by", () => {
    const facts = truthFacts(fixture);
    for (const search of JUDGE_SEARCHES) {
      const truth = criteriaTruth(search.criteria, fixture.people[0] ?? fail(), search.rule, facts);
      search.criteria.forEach((criterion, i) => {
        if (criterion.kind === "semantic") expect(truth[i], `${search.id} ${criterion.field}`).not.toBeNull();
      });
    }
  });

  it("cover every field except other, and all six families", () => {
    const fields = new Set(JUDGE_SEARCHES.flatMap((search) => search.criteria.map((criterion) => criterion.field)));
    expect(fields.size).toBe(14);
    expect(fields.has("other")).toBe(false);
    expect(new Set(JUDGE_SEARCHES.map((search) => search.family))).toEqual(new Set([1, 2, 3, 4, 5, 6]));
  });
});

function fail(): never {
  throw new Error("The fixture firm has no people");
}
