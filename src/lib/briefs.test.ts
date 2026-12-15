import { describe, expect, it } from "vitest";
import { answerKey, BRIEFS, type SeatRule } from "./briefs";
import type { CompanyFacts, PersonFacts, Seat } from "./firm";

const companies: CompanyFacts[] = [
  { id: 1, industry: "fintech", stage: "Series B" },
  { id: 2, industry: "fintech", stage: "Series C" },
  { id: 3, industry: "healthtech", stage: "Series B" },
];

const seat = (overrides: Partial<Seat>): Seat => ({
  function: "Engineering",
  level: "VP",
  companyId: 1,
  startYear: 2019,
  endYear: 2022,
  ...overrides,
});

const person = (id: number, ...seats: Seat[]): PersonFacts => ({ id, seats });

const t1: SeatRule = {
  kind: "held-seat-in-window",
  function: "Engineering",
  levels: ["VP"],
  company: { industry: "fintech", stage: "Series B" },
  from: 2019,
  to: 2022,
};

describe("answerKey for a seat held in a time window", () => {
  it("counts any seat that overlaps the window, not only seats inside it", () => {
    const people = [
      person(1, seat({ startYear: 2021, endYear: 2024 })),
      person(2, seat({ startYear: 2015, endYear: 2019 })),
      person(3, seat({ startYear: 2022, endYear: 2025 })),
      person(4, seat({ startYear: 2014, endYear: 2018 })),
      person(5, seat({ startYear: 2023, endYear: 2025 })),
    ];
    expect(answerKey(t1, { companies, people })).toEqual([1, 2, 3]);
  });

  it("treats a current seat with no end year as running to today", () => {
    const people = [person(1, seat({ startYear: 2020, endYear: null })), person(2, seat({ startYear: 2024, endYear: null }))];
    expect(answerKey(t1, { companies, people })).toEqual([1]);
  });

  it("needs the right function, level and company type on the same seat", () => {
    const people = [
      person(1, seat({ function: "Product" })),
      person(2, seat({ level: "SVP" })),
      person(3, seat({ companyId: 2 })),
      person(4, seat({ companyId: 3 })),
      person(5, seat({ function: "Product" }), seat({ companyId: 2, startYear: 2023, endYear: null })),
      person(6, seat({ level: "Director", startYear: 2015, endYear: 2019 }), seat({ startYear: 2019, endYear: null })),
    ];
    expect(answerKey(t1, { companies, people })).toEqual([6]);
  });
});

describe("BRIEFS", () => {
  it("holds the approved sentence and rule for T1", () => {
    expect(BRIEFS).toContainEqual({
      id: "T1",
      set: "test",
      family: 1,
      sentence: "Was VP Engineering at a Series B fintech between 2019 and 2022",
      rule: t1,
    });
  });
});
