import type { CompanyFacts, JobFunction, Industry, Level, PersonFacts, Seat, Stage } from "./firm";

// The firm's "today". Fixed so the same seed always gives the same firm, whenever it runs.
export const FIRM_YEAR = 2026;

// A company condition uses the company's true attributes from the hidden facts, even where the
// visible record is missing them. A company has one funding stage in the hidden facts, so
// "a Series B fintech" means a fintech whose stage is Series B.
export type SeatRule = {
  kind: "held-seat-in-window";
  function: JobFunction;
  levels: Level[];
  company: { industry: Industry; stage?: Stage };
  from: number;
  to: number;
};

export type Brief = {
  id: string;
  set: "dev" | "test";
  family: 1 | 2 | 3 | 4 | 5 | 6;
  sentence: string;
  rule: SeatRule;
};

export const BRIEFS: Brief[] = [
  {
    id: "T1",
    set: "test",
    family: 1,
    sentence: "Was VP Engineering at a Series B fintech between 2019 and 2022",
    rule: {
      kind: "held-seat-in-window",
      function: "Engineering",
      levels: ["VP"],
      company: { industry: "fintech", stage: "Series B" },
      from: 2019,
      to: 2022,
    },
  },
];

export type HiddenFacts = { companies: CompanyFacts[]; people: PersonFacts[] };

// Person ids, ascending, of everyone whose hidden facts satisfy the rule.
export function answerKey(rule: SeatRule, facts: HiddenFacts): number[] {
  const companies = new Map(facts.companies.map((company) => [company.id, company]));
  return facts.people
    .filter((person) =>
      person.seats.some((seat) => {
        const company = companies.get(seat.companyId);
        if (!company) throw new Error(`Seat of person ${person.id} names unknown company ${seat.companyId}`);
        return (
          seat.function === rule.function &&
          rule.levels.includes(seat.level) &&
          companyFitsRule(company, rule) &&
          seatOverlapsWindow(seat, rule)
        );
      }),
    )
    .map((person) => person.id)
    .sort((a, b) => a - b);
}

export function companyFitsRule(company: CompanyFacts, rule: SeatRule): boolean {
  return company.industry === rule.company.industry && (rule.company.stage === undefined || company.stage === rule.company.stage);
}

export function seatOverlapsWindow(seat: Pick<Seat, "startYear" | "endYear">, rule: SeatRule): boolean {
  return seat.startYear <= rule.to && (seat.endYear ?? FIRM_YEAR) >= rule.from;
}
