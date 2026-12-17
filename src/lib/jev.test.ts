import { describe, expect, it } from "vitest";
import type { Criterion } from "./funnel-criteria";
import { accepts, requestQuestions, verdicts, type QuestionSet } from "./jev";

const job = (field: Criterion["field"], ...value: string[]): Criterion => ({ kind: "structured", field, value, mustHave: true });
const said = (field: Criterion["field"], value: string): Criterion => ({ kind: "semantic", field, value: [value], mustHave: true });

// "Was a VP of Sales between 2016 and 2019, and would move to Lisbon": years (1), function (2),
// level (3) and a criterion about the whole record (4).
const criteria = [job("years", "2016-2019"), job("function", "Sales"), job("level", "VP"), said("relocation", "Lisbon")];
const items = [
  { startYear: 2020, endYear: null },
  { startYear: 2014, endYear: 2017 },
];

describe("combining Jev's answers", () => {
  it("needs one job to meet every job requirement, not each requirement met by some job", () => {
    // Job 0 is a VP job outside the years; job 1 is a sales job inside them but not a VP's.
    const split = { a2_j0: 0.1, a3_j0: 0.9, a2_j1: 0.95, a3_j1: 0.2, r4: 0.8 };
    expect(accepts(criteria, items, split)).toBe(false);
    expect(accepts(criteria, items, { ...split, a3_j1: 0.7 })).toBe(true);
  });

  it("compares the years in code, so a job outside them fails whatever the answers say", () => {
    const yesToAll = { a2_j0: 1, a3_j0: 1, a2_j1: 0, a3_j1: 0, r4: 1 };
    expect(accepts(criteria, items, yesToAll)).toBe(false);
    expect(accepts([job("years", "current"), ...criteria.slice(1)], items, yesToAll)).toBe(true);
    // A job held from 2014 to 2017 meets 2016-2019, as it was held for part of it.
    expect(accepts(criteria, items, { ...yesToAll, a2_j1: 1, a3_j1: 1 })).toBe(true);
  });

  it("takes an answer of 0.5 or more as yes, and a must-have about the whole record must be yes", () => {
    const fits = { a2_j0: 0, a3_j0: 0, a2_j1: 0.5, a3_j1: 0.5, r4: 0.5 };
    expect(accepts(criteria, items, fits)).toBe(true);
    expect(accepts(criteria, items, { ...fits, r4: 0.49 })).toBe(false);
  });

  it("judges each criterion against the job that meets every must-have, or fails one the closest jobs disagree on", () => {
    expect(verdicts(criteria, items, { a2_j0: 0, a3_j0: 0, a2_j1: 1, a3_j1: 1, r4: 0 })).toEqual([true, true, true, false]);
    // No job meets all three: job 0 meets level only, job 1 years and function. Job 1 is closest.
    expect(verdicts(criteria, items, { a2_j0: 0, a3_j0: 1, a2_j1: 1, a3_j1: 0, r4: 1 })).toEqual([true, true, false, true]);
    // Two jobs tie at two of three and disagree on function and level, so both fail.
    const tied = [
      { startYear: 2014, endYear: 2017 },
      { startYear: 2016, endYear: 2018 },
    ];
    expect(verdicts(criteria, tied, { a2_j0: 1, a3_j0: 0, a2_j1: 0, a3_j1: 1, r4: 1 })).toEqual([true, false, false, true]);
  });
});

describe("a Jev request", () => {
  it("asks each job question of every job, the grouped one too, and each record question once", () => {
    const set: QuestionSet = {
      job_questions: [{ criterion: 2, question: "Is `jobs[{i}]` a sales job?", true: "The title names sales.", false: "" }],
      record_questions: [{ criterion: 4, question: "Do the `notes` say the person would move to Lisbon?", true: "", false: "" }],
      grouped_job_question: { question: "Is `jobs[{i}]` a VP sales job?", true: "", false: "" },
    };
    const questions = requestQuestions(set, 2);
    expect(Object.keys(questions)).toEqual(["a2_j0", "b_j0", "a2_j1", "b_j1", "r4"]);
    expect(questions.a2_j1).toEqual({ type: "noul", instructions: "Is `jobs[1]` a sales job?", criteria: { true: "The title names sales.", false: "" } });
    expect(questions.r4).toEqual({ type: "noul", instructions: "Do the `notes` say the person would move to Lisbon?" });
  });
});
