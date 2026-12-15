import { describe, expect, it } from "vitest";
import { answerKey, BRIEFS, type Rule } from "./briefs";
import type { Candidacy, CompanyFacts, HiddenFacts, PersonFacts, SearchFacts, Seat } from "./facts";

const company = (id: number, overrides: Partial<CompanyFacts> = {}): CompanyFacts => ({
  id,
  industry: "fintech",
  stage: "Series B",
  ownership: "venture-backed",
  revenue: "$10-50M",
  headcount: "50 to 199",
  hq: "New York",
  ...overrides,
});

const companies: CompanyFacts[] = [
  company(1),
  company(2, { stage: "Series C" }),
  company(3, { industry: "healthtech" }),
  company(4, { stage: null, ownership: "private-equity-backed", revenue: "$50-100M" }),
  company(5, { stage: null, ownership: "private-equity-backed", revenue: "$100-500M" }),
];

const searches: SearchFacts[] = [
  { id: 1, function: "Finance", level: "C-level", companyId: 3, year: 2020 },
  { id: 2, function: "Finance", level: "C-level", companyId: 3, year: 2023 },
  { id: 3, function: "Sales", level: "VP", companyId: 3, year: 2021 },
  { id: 4, function: "Sales", level: "VP", companyId: 2, year: 2024 },
  { id: 5, function: "Product", level: "Director", companyId: 2, year: 2022 },
];

const seat = (overrides: Partial<Seat>): Seat => ({
  function: "Engineering",
  level: "VP",
  companyId: 1,
  startYear: 2019,
  endYear: 2022,
  ...overrides,
});

const person = (id: number, overrides: Partial<PersonFacts> = {}): PersonFacts => ({
  id,
  seats: [seat({ endYear: null })],
  location: "Boston",
  relocatesTo: [],
  availability: "settled",
  payFromK: 300,
  wantsNext: { function: "Engineering", level: "VP" },
  candidacies: [],
  ...overrides,
});

const withSeats = (id: number, ...seats: Seat[]) => person(id, { seats });
const withCandidacies = (id: number, ...candidacies: Candidacy[]) => person(id, { candidacies });
const key = (rule: Rule, people: PersonFacts[]) => answerKey(rule, { companies, searches, people } satisfies HiddenFacts);

const t1: Rule = {
  seat: { when: { from: 2019, to: 2022 }, function: "Engineering", levels: ["VP"], company: { industry: "fintech", stage: "Series B" } },
};

describe("answerKey for a seat held in a time window", () => {
  it("counts any seat that overlaps the window, not only seats inside it", () => {
    const people = [
      withSeats(1, seat({ startYear: 2021, endYear: 2024 })),
      withSeats(2, seat({ startYear: 2015, endYear: 2019 })),
      withSeats(3, seat({ startYear: 2022, endYear: 2025 })),
      withSeats(4, seat({ startYear: 2014, endYear: 2018 })),
      withSeats(5, seat({ startYear: 2023, endYear: 2025 })),
    ];
    expect(key(t1, people)).toEqual([1, 2, 3]);
  });

  it("treats a current seat with no end year as running to today", () => {
    const people = [withSeats(1, seat({ startYear: 2020, endYear: null })), withSeats(2, seat({ startYear: 2024, endYear: null }))];
    expect(key(t1, people)).toEqual([1]);
  });

  it("needs the right function, level and company type on the same seat", () => {
    const people = [
      withSeats(1, seat({ function: "Product" })),
      withSeats(2, seat({ level: "SVP" })),
      withSeats(3, seat({ companyId: 2 })),
      withSeats(4, seat({ companyId: 3 })),
      withSeats(5, seat({ function: "Product" }), seat({ companyId: 2, startYear: 2023, endYear: null })),
      withSeats(6, seat({ level: "Director", startYear: 2015, endYear: 2019 }), seat({ startYear: 2019, endYear: null })),
    ];
    expect(key(t1, people)).toEqual([6]);
  });
});

describe("answerKey for the current seat", () => {
  const rule: Rule = { seat: { when: "current", function: "Sales", levels: ["VP"], company: { ownership: "private-equity-backed" } } };

  it("uses only the seat with no end year, never an earlier one", () => {
    const people = [
      withSeats(1, seat({ function: "Sales", companyId: 1, endYear: 2024 }), seat({ function: "Sales", companyId: 4, startYear: 2024, endYear: null })),
      withSeats(2, seat({ function: "Sales", companyId: 4, endYear: 2024 }), seat({ function: "Sales", companyId: 1, startYear: 2024, endYear: null })),
    ];
    expect(key(rule, people)).toEqual([1]);
  });

  it("can test the company alone, whatever the function and level", () => {
    const pe5080: Rule = { seat: { when: "current", company: { ownership: "private-equity-backed", revenue: "$50-100M" } } };
    const people = [
      withSeats(1, seat({ function: "Marketing", level: "Director", companyId: 4, endYear: null })),
      withSeats(2, seat({ companyId: 5, endYear: null })),
      withSeats(3, seat({ companyId: 4, endYear: 2022 }), seat({ companyId: 1, startYear: 2022, endYear: null })),
    ];
    expect(key(pe5080, people)).toEqual([1]);
  });
});

describe("answerKey for facts that only notes carry", () => {
  it("matches relocation, availability, expected pay and the seat wanted next", () => {
    const people = [
      person(1, { relocatesTo: ["Berlin", "London"] }),
      person(2, { relocatesTo: ["Paris"] }),
      person(3, { availability: "actively looking" }),
      person(4, { availability: "open" }),
      person(5, { payFromK: 250 }),
      person(6, { payFromK: 300 }),
      person(7, { wantsNext: { function: "Engineering", level: "C-level" } }),
      person(8, { wantsNext: { function: "Engineering", level: "SVP" } }),
    ];
    expect(key({ relocatesTo: "London" }, people)).toEqual([1]);
    expect(key({ availability: "actively looking" }, people)).toEqual([3]);
    expect(key({ payUnderK: 300 }, people)).toEqual([5]);
    expect(key({ wantsNext: { function: "Engineering", level: "C-level" } }, people)).toEqual([7]);
  });

  it("needs the current seat as well when the rule names one", () => {
    const rule: Rule = { seat: { when: "current", function: "Engineering", levels: ["VP", "SVP", "C-level"] }, relocatesTo: "Berlin" };
    const people = [
      person(1, { relocatesTo: ["Berlin"] }),
      person(2, { relocatesTo: ["Berlin"], seats: [seat({ level: "Senior Director", endYear: null })] }),
    ];
    expect(key(rule, people)).toEqual([1]);
  });
});

describe("answerKey for history with our firm", () => {
  const cfoFinalist: Rule = { candidacy: { search: { function: "Finance", level: "C-level" }, reached: "finalist", notPlaced: true } };

  it("counts reaching a stage as reaching it or going further", () => {
    const interviewed: Rule = { candidacy: { search: {}, reached: "interviewed" } };
    const people = [
      withCandidacies(1, { searchId: 5, stage: "screened", reason: "timing" }),
      withCandidacies(2, { searchId: 5, stage: "interviewed", reason: "compensation" }),
      withCandidacies(3, { searchId: 1, stage: "shortlisted", reason: "client chose someone else" }),
      withCandidacies(4, { searchId: 4, stage: "placed", reason: null }),
    ];
    expect(key(interviewed, people)).toEqual([2, 3, 4]);
  });

  it("needs the stage, the outcome and the search's seat on the same candidacy", () => {
    const people = [
      withCandidacies(1, { searchId: 1, stage: "finalist", reason: "client chose someone else" }),
      withCandidacies(2, { searchId: 1, stage: "placed", reason: null }),
      withCandidacies(3, { searchId: 1, stage: "shortlisted", reason: "timing" }),
      withCandidacies(4, { searchId: 3, stage: "finalist", reason: "timing" }),
      withCandidacies(5, { searchId: 1, stage: "placed", reason: null }, { searchId: 2, stage: "finalist", reason: "location" }),
    ];
    expect(key(cfoFinalist, people)).toEqual([1, 5]);
  });

  it("matches the reason only on a candidacy that was not placed", () => {
    const lostOverLocation: Rule = { candidacy: { search: { function: "Product" }, reached: "contacted", notPlaced: true, reason: "location" } };
    const people = [
      withCandidacies(1, { searchId: 5, stage: "contacted", reason: "location" }),
      withCandidacies(2, { searchId: 5, stage: "contacted", reason: "timing" }),
      withCandidacies(3, { searchId: 1, stage: "screened", reason: "location" }),
    ];
    expect(key(lostOverLocation, people)).toEqual([1]);
  });

  it("counts different searches when a rule needs more than one", () => {
    const twice: Rule = { candidacy: { search: { function: "Sales", level: "VP" }, reached: "interviewed", searches: 2 } };
    const people = [
      withCandidacies(1, { searchId: 3, stage: "interviewed", reason: "timing" }, { searchId: 4, stage: "finalist", reason: "location" }),
      withCandidacies(2, { searchId: 3, stage: "interviewed", reason: "timing" }, { searchId: 4, stage: "screened", reason: "timing" }),
      withCandidacies(3, { searchId: 3, stage: "placed", reason: null }, { searchId: 1, stage: "finalist", reason: "timing" }),
    ];
    expect(key(twice, people)).toEqual([1]);
  });
});

// The approved sentences, word for word.
const APPROVED: Record<string, string> = {
  T1: "Was VP Engineering at a Series B fintech between 2019 and 2022",
  T2: "ran marketing at a healthtech company sometime between 2016 and 2019",
  T3: "CFO at an e-commerce company any time from 2018 to 2021",
  T4: "product directors who were at a cybersecurity company in 2020 or 2021",
  T5: "was a VP of Sales at a PE-backed logistics company between 2015 and 2019",
  T6: "Open to relocating to London",
  T7: "CFOs who are actively looking right now",
  T8: "marketing VPs who want a CMO role next",
  T9: "engineering leaders who'd move to Berlin",
  T10: "product VPs expecting under $300k",
  T11: "Finalists from our past CFO searches who were not placed",
  T12: "people we lost over location in our product searches",
  T13: "people we've interviewed for more than one VP Sales search",
  T14: "shortlisted for a CMO search but the client went with someone else",
  T15: "got to the final round in one of our VP Engineering searches but it fell through on comp",
  T16: "Currently a VP of Sales at a cybersecurity company",
  T17: "current CFOs at logistics companies",
  T18: "who's running product at an AI infrastructure company right now",
  T19: "marketing VPs currently at a public company",
  T20: "current customer success leaders at fintechs",
  T21: "Heads of engineering at devtools companies",
  T22: "VPs of customer success at HR tech companies",
  T23: "CROs at e-commerce companies",
  T24: "heads of finance at healthtech companies",
  T25: "chief product officers at cybersecurity companies",
  T26: "Candidates from PE-backed companies with $50-100M revenue we've previously interviewed",
  T27: "finance leaders at bootstrapped companies who we've shortlisted before",
  T28: "sales VPs at Series C companies with 200 to 500 people",
  T29: "engineering leaders at PE-backed healthtech companies headquartered in Boston",
  T30: "product leaders at public companies with over $500M revenue we've screened before",
  D1: "was a CMO at a devtools company between 2017 and 2020",
  D2: "engineering directors who were at an AI infrastructure company in 2021 or 2022",
  D3: "sales leaders open to moving to Singapore",
  D4: "finance VPs who want to step up to CFO",
  D5: "finalists in our VP Product searches who didn't get placed",
  D6: "people we lost over comp in our customer success searches",
  D7: "current VPs of engineering at logistics companies",
  D8: "heads of marketing at fintechs",
  D9: "customer success leaders at PE-backed companies with $10-50M revenue",
  D10: "CFOs at Series D+ companies we've interviewed before",
};

describe("BRIEFS", () => {
  it("holds the 40 approved sentences: 30 test briefs, five per family, and 10 dev briefs", () => {
    expect(Object.fromEntries(BRIEFS.map((brief) => [brief.id, brief.sentence]))).toEqual(APPROVED);
    const tests = BRIEFS.filter((brief) => brief.set === "test");
    expect(tests).toHaveLength(30);
    for (const family of [1, 2, 3, 4, 5, 6]) expect(tests.filter((brief) => brief.family === family)).toHaveLength(5);
    expect(BRIEFS.filter((brief) => brief.set === "dev").map((brief) => brief.family)).toEqual([1, 1, 2, 2, 3, 3, 4, 5, 6, 6]);
  });

  it("holds T1's rule", () => {
    expect(BRIEFS.find((brief) => brief.id === "T1")?.rule).toEqual(t1);
  });
});
