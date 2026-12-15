import {
  AVAILABILITIES,
  CITIES,
  FIRM_YEAR,
  FUNCTIONS,
  HEADCOUNT_BANDS,
  INDUSTRIES,
  LEVELS,
  OWNERSHIPS,
  PAY_BANDS_K,
  REASONS,
  REVENUE_BANDS,
  STAGES,
  payBandTopK,
  SEARCH_STAGES,
  type Availability,
  type City,
  type CompanyFacts,
  type HeadcountBand,
  type HiddenFacts,
  type Industry,
  type JobFunction,
  type Level,
  type Ownership,
  type PersonFacts,
  type Reason,
  type RevenueBand,
  type SearchFacts,
  type SearchStage,
  type Seat,
  type Stage,
} from "./facts";

// A brief's rule is a set of conditions over hidden facts, all of which must hold. Every brief is
// written with the same few kinds of condition: a seat, facts only notes carry, and a person's
// history with the firm.

// Company conditions use the company's true attributes, even where the visible record lacks them.
// A company has one funding stage in the hidden facts, so "a Series B fintech" is a fintech whose
// stage is Series B.
export type CompanyCondition = {
  industry?: Industry;
  stage?: Stage;
  ownership?: Ownership;
  revenue?: RevenueBand;
  headcount?: HeadcountBand;
  hq?: City;
};

// A seat in a time window means the seat overlaps it: a seat from 2021 to 2024 matches "2019 to
// 2022", and a current seat runs to today. "current" is the seat the person truly holds now, even
// when their visible record is out of date.
export type Window = { from: number; to: number };
export type SeatCondition = { when: "current" | Window; function?: JobFunction; levels?: Level[]; company?: CompanyCondition };

// One past search, or with `searches`, that many different ones, in each of which the person
// reached the stage or went further, and, if asked, was not placed, for the given reason. The search
// is described by the seat it was filling: "a CFO search" is a C-level Finance search.
export type CandidacyCondition = {
  search: { function?: JobFunction; level?: Level };
  reached: SearchStage;
  notPlaced?: boolean;
  reason?: Reason;
  searches?: number;
};

export type Rule = {
  seat?: SeatCondition;
  relocatesTo?: City;
  availability?: Availability;
  // The whole expected pay band is below this many thousand dollars.
  payUnderK?: number;
  wantsNext?: { function: JobFunction; level: Level };
  candidacy?: CandidacyCondition;
};

export type Brief = {
  id: string;
  set: "dev" | "test";
  family: 1 | 2 | 3 | 4 | 5 | 6;
  sentence: string;
  rule: Rule;
};

// Words used in the approved rules. "VP" alone means the VP level only.
const LEADER: Level[] = ["VP", "SVP", "C-level"];
const HEAD_OF: Level[] = ["VP", "SVP"];
const DIRECTOR: Level[] = ["Director", "Senior Director"];
const now = "current" as const;

const test = (id: string, family: Brief["family"], sentence: string, rule: Rule): Brief => ({ id, set: "test", family, sentence, rule });
const dev = (id: string, family: Brief["family"], sentence: string, rule: Rule): Brief => ({ id, set: "dev", family, sentence, rule });

// Drafted with an LLM and reviewed by the owner. Each rule is the approved "who counts as a match",
// word for word in meaning.
export const BRIEFS: Brief[] = [
  test("T1", 1, "Was VP Engineering at a Series B fintech between 2019 and 2022", {
    seat: { when: { from: 2019, to: 2022 }, function: "Engineering", levels: ["VP"], company: { industry: "fintech", stage: "Series B" } },
  }),
  test("T2", 1, "ran marketing at a healthtech company sometime between 2016 and 2019", {
    seat: { when: { from: 2016, to: 2019 }, function: "Marketing", levels: LEADER, company: { industry: "healthtech" } },
  }),
  test("T3", 1, "CFO at an e-commerce company any time from 2018 to 2021", {
    seat: { when: { from: 2018, to: 2021 }, function: "Finance", levels: ["C-level"], company: { industry: "e-commerce" } },
  }),
  test("T4", 1, "product directors who were at a cybersecurity company in 2020 or 2021", {
    seat: { when: { from: 2020, to: 2021 }, function: "Product", levels: DIRECTOR, company: { industry: "cybersecurity" } },
  }),
  test("T5", 1, "was a VP of Sales at a PE-backed logistics company between 2015 and 2019", {
    seat: {
      when: { from: 2015, to: 2019 },
      function: "Sales",
      levels: ["VP"],
      company: { industry: "logistics", ownership: "private-equity-backed" },
    },
  }),

  test("T6", 2, "Open to relocating to London", { relocatesTo: "London" }),
  test("T7", 2, "CFOs who are actively looking right now", {
    seat: { when: now, function: "Finance", levels: ["C-level"] },
    availability: "actively looking",
  }),
  test("T8", 2, "marketing VPs who want a CMO role next", {
    seat: { when: now, function: "Marketing", levels: ["VP"] },
    wantsNext: { function: "Marketing", level: "C-level" },
  }),
  test("T9", 2, "engineering leaders who'd move to Berlin", {
    seat: { when: now, function: "Engineering", levels: LEADER },
    relocatesTo: "Berlin",
  }),
  test("T10", 2, "product VPs expecting under $300k", {
    seat: { when: now, function: "Product", levels: ["VP"] },
    payUnderK: 300,
  }),

  test("T11", 3, "Finalists from our past CFO searches who were not placed", {
    candidacy: { search: { function: "Finance", level: "C-level" }, reached: "finalist", notPlaced: true },
  }),
  test("T12", 3, "people we lost over location in our product searches", {
    candidacy: { search: { function: "Product" }, reached: "contacted", notPlaced: true, reason: "location" },
  }),
  test("T13", 3, "people we've interviewed for more than one VP Sales search", {
    candidacy: { search: { function: "Sales", level: "VP" }, reached: "interviewed", searches: 2 },
  }),
  test("T14", 3, "shortlisted for a CMO search but the client went with someone else", {
    candidacy: {
      search: { function: "Marketing", level: "C-level" },
      reached: "shortlisted",
      notPlaced: true,
      reason: "client chose someone else",
    },
  }),
  test("T15", 3, "got to the final round in one of our VP Engineering searches but it fell through on comp", {
    candidacy: { search: { function: "Engineering", level: "VP" }, reached: "finalist", notPlaced: true, reason: "compensation" },
  }),

  test("T16", 4, "Currently a VP of Sales at a cybersecurity company", {
    seat: { when: now, function: "Sales", levels: ["VP"], company: { industry: "cybersecurity" } },
  }),
  test("T17", 4, "current CFOs at logistics companies", {
    seat: { when: now, function: "Finance", levels: ["C-level"], company: { industry: "logistics" } },
  }),
  test("T18", 4, "who's running product at an AI infrastructure company right now", {
    seat: { when: now, function: "Product", levels: LEADER, company: { industry: "AI infrastructure" } },
  }),
  test("T19", 4, "marketing VPs currently at a public company", {
    seat: { when: now, function: "Marketing", levels: ["VP"], company: { ownership: "public" } },
  }),
  test("T20", 4, "current customer success leaders at fintechs", {
    seat: { when: now, function: "Customer Success", levels: LEADER, company: { industry: "fintech" } },
  }),

  test("T21", 5, "Heads of engineering at devtools companies", {
    seat: { when: now, function: "Engineering", levels: HEAD_OF, company: { industry: "devtools" } },
  }),
  test("T22", 5, "VPs of customer success at HR tech companies", {
    seat: { when: now, function: "Customer Success", levels: ["VP"], company: { industry: "HR tech" } },
  }),
  test("T23", 5, "CROs at e-commerce companies", {
    seat: { when: now, function: "Sales", levels: ["C-level"], company: { industry: "e-commerce" } },
  }),
  test("T24", 5, "heads of finance at healthtech companies", {
    seat: { when: now, function: "Finance", levels: HEAD_OF, company: { industry: "healthtech" } },
  }),
  test("T25", 5, "chief product officers at cybersecurity companies", {
    seat: { when: now, function: "Product", levels: ["C-level"], company: { industry: "cybersecurity" } },
  }),

  test("T26", 6, "Candidates from PE-backed companies with $50-100M revenue we've previously interviewed", {
    seat: { when: now, company: { ownership: "private-equity-backed", revenue: "$50-100M" } },
    candidacy: { search: {}, reached: "interviewed" },
  }),
  test("T27", 6, "finance leaders at bootstrapped companies who we've shortlisted before", {
    seat: { when: now, function: "Finance", levels: LEADER, company: { ownership: "bootstrapped" } },
    candidacy: { search: {}, reached: "shortlisted" },
  }),
  test("T28", 6, "sales VPs at Series C companies with 200 to 500 people", {
    seat: { when: now, function: "Sales", levels: ["VP"], company: { stage: "Series C", headcount: "200 to 500" } },
  }),
  test("T29", 6, "engineering leaders at PE-backed healthtech companies headquartered in Boston", {
    seat: {
      when: now,
      function: "Engineering",
      levels: LEADER,
      company: { industry: "healthtech", ownership: "private-equity-backed", hq: "Boston" },
    },
  }),
  test("T30", 6, "product leaders at public companies with over $500M revenue we've screened before", {
    seat: { when: now, function: "Product", levels: LEADER, company: { ownership: "public", revenue: "over $500M" } },
    candidacy: { search: {}, reached: "screened" },
  }),

  dev("D1", 1, "was a CMO at a devtools company between 2017 and 2020", {
    seat: { when: { from: 2017, to: 2020 }, function: "Marketing", levels: ["C-level"], company: { industry: "devtools" } },
  }),
  dev("D2", 1, "engineering directors who were at an AI infrastructure company in 2021 or 2022", {
    seat: { when: { from: 2021, to: 2022 }, function: "Engineering", levels: DIRECTOR, company: { industry: "AI infrastructure" } },
  }),
  dev("D3", 2, "sales leaders open to moving to Singapore", {
    seat: { when: now, function: "Sales", levels: LEADER },
    relocatesTo: "Singapore",
  }),
  dev("D4", 2, "finance VPs who want to step up to CFO", {
    seat: { when: now, function: "Finance", levels: ["VP"] },
    wantsNext: { function: "Finance", level: "C-level" },
  }),
  dev("D5", 3, "finalists in our VP Product searches who didn't get placed", {
    candidacy: { search: { function: "Product", level: "VP" }, reached: "finalist", notPlaced: true },
  }),
  dev("D6", 3, "people we lost over comp in our customer success searches", {
    candidacy: { search: { function: "Customer Success" }, reached: "contacted", notPlaced: true, reason: "compensation" },
  }),
  dev("D7", 4, "current VPs of engineering at logistics companies", {
    seat: { when: now, function: "Engineering", levels: ["VP"], company: { industry: "logistics" } },
  }),
  dev("D8", 5, "heads of marketing at fintechs", {
    seat: { when: now, function: "Marketing", levels: HEAD_OF, company: { industry: "fintech" } },
  }),
  dev("D9", 6, "customer success leaders at PE-backed companies with $10-50M revenue", {
    seat: {
      when: now,
      function: "Customer Success",
      levels: LEADER,
      company: { ownership: "private-equity-backed", revenue: "$10-50M" },
    },
  }),
  dev("D10", 6, "CFOs at Series D+ companies we've interviewed before", {
    seat: { when: now, function: "Finance", levels: ["C-level"], company: { stage: "Series D+" } },
    candidacy: { search: {}, reached: "interviewed" },
  }),
];

export type FactIndex = { companies: Map<number, CompanyFacts>; searches: Map<number, SearchFacts> };

export function indexFacts(facts: Pick<HiddenFacts, "companies" | "searches">): FactIndex {
  return {
    companies: new Map(facts.companies.map((company) => [company.id, company])),
    searches: new Map(facts.searches.map((search) => [search.id, search])),
  };
}

// Person ids, ascending, of everyone whose hidden facts satisfy the rule.
export function answerKey(rule: Rule, facts: HiddenFacts): number[] {
  const index = indexFacts(facts);
  return facts.people
    .filter((person) => matchesRule(rule, person, index))
    .map((person) => person.id)
    .sort((a, b) => a - b);
}

export function matchesRule(rule: Rule, person: PersonFacts, index: FactIndex): boolean {
  const { seat, candidacy } = rule;
  if (seat && !person.seats.some((held) => seatMatches(seat, held, index))) return false;
  if (rule.relocatesTo && !person.relocatesTo.includes(rule.relocatesTo)) return false;
  if (rule.availability && person.availability !== rule.availability) return false;
  if (rule.payUnderK !== undefined) {
    const top = payBandTopK(person.payFromK);
    if (top === null || top > rule.payUnderK) return false;
  }
  if (rule.wantsNext && (person.wantsNext.function !== rule.wantsNext.function || person.wantsNext.level !== rule.wantsNext.level)) {
    return false;
  }
  if (candidacy && person.candidacies.filter((held) => candidacyMatches(candidacy, held, index)).length < (candidacy.searches ?? 1)) {
    return false;
  }
  return true;
}

export function seatMatches(condition: SeatCondition, seat: Seat, index: FactIndex): boolean {
  if (condition.function && seat.function !== condition.function) return false;
  if (condition.levels && !condition.levels.includes(seat.level)) return false;
  if (!seatInWhen(condition.when, seat)) return false;
  return !condition.company || companyMatches(condition.company, lookup(index.companies, seat.companyId, "company"));
}

export function seatInWhen(when: SeatCondition["when"], seat: Pick<Seat, "startYear" | "endYear">): boolean {
  if (when === "current") return seat.endYear === null;
  return seat.startYear <= when.to && (seat.endYear ?? FIRM_YEAR) >= when.from;
}

export function companyMatches(condition: CompanyCondition, company: CompanyFacts): boolean {
  return (
    (condition.industry === undefined || company.industry === condition.industry) &&
    (condition.stage === undefined || company.stage === condition.stage) &&
    (condition.ownership === undefined || company.ownership === condition.ownership) &&
    (condition.revenue === undefined || company.revenue === condition.revenue) &&
    (condition.headcount === undefined || company.headcount === condition.headcount) &&
    (condition.hq === undefined || company.hq === condition.hq)
  );
}

export function candidacyMatches(
  condition: CandidacyCondition,
  candidacy: PersonFacts["candidacies"][number],
  index: FactIndex,
): boolean {
  const search = lookup(index.searches, candidacy.searchId, "search");
  return (
    (condition.search.function === undefined || search.function === condition.search.function) &&
    (condition.search.level === undefined || search.level === condition.search.level) &&
    SEARCH_STAGES.indexOf(candidacy.stage) >= SEARCH_STAGES.indexOf(condition.reached) &&
    (!condition.notPlaced || candidacy.stage !== "placed") &&
    (condition.reason === undefined || candidacy.reason === condition.reason)
  );
}

function lookup<T>(map: Map<number, T>, id: number, what: string): T {
  const found = map.get(id);
  if (!found) throw new Error(`Unknown ${what} ${id}`);
  return found;
}

// The near-miss neighbours of a rule: for each of its conditions, the rules that change only that
// condition, one notch away. Someone outside the answer key who matches a neighbour fails the brief
// for exactly that one reason: the right seat in the wrong years, the right company type in another
// function, a relocation to a different city, one stage short in a past search, and so on.
export type NearMissCondition =
  | "years"
  | "current"
  | "function"
  | "level"
  | "industry"
  | "stage"
  | "ownership"
  | "revenue"
  | "headcount"
  | "headquarters"
  | "relocation"
  | "availability"
  | "pay"
  | "next seat"
  | "search function"
  | "search level"
  | "stage reached"
  | "placed"
  | "reason"
  | "number of searches";

export type NearMiss = { condition: NearMissCondition; rule: Rule };

export function nearMisses(rule: Rule): NearMiss[] {
  const found: NearMiss[] = [];
  const add = (condition: NearMissCondition, changed: Rule) => found.push({ condition, rule: changed });
  const { seat, candidacy } = rule;
  if (seat) {
    const withSeat = (changes: Partial<SeatCondition>) => ({ ...rule, seat: { ...seat, ...changes } });
    // "Any time" stands for the seat in other years; the planter and the count both also require
    // that the person fails the brief itself.
    add(seat.when === "current" ? "current" : "years", withSeat({ when: { from: 0, to: FIRM_YEAR } }));
    if (seat.function) for (const f of others(FUNCTIONS, seat.function)) add("function", withSeat({ function: f }));
    if (seat.levels) for (const level of adjacentLevels(seat.levels)) add("level", withSeat({ levels: [level] }));
    const company = seat.company;
    if (company) {
      const withCompany = (changes: CompanyCondition) => withSeat({ company: { ...company, ...changes } });
      if (company.industry) for (const industry of others(INDUSTRIES, company.industry)) add("industry", withCompany({ industry }));
      if (company.stage) for (const stage of beside(STAGES, company.stage)) add("stage", withCompany({ stage }));
      if (company.ownership) for (const ownership of others(OWNERSHIPS, company.ownership)) add("ownership", withCompany({ ownership }));
      if (company.revenue) for (const revenue of beside(REVENUE_BANDS, company.revenue)) add("revenue", withCompany({ revenue }));
      if (company.headcount) for (const headcount of beside(HEADCOUNT_BANDS, company.headcount)) add("headcount", withCompany({ headcount }));
      if (company.hq) for (const hq of others(CITIES, company.hq)) add("headquarters", withCompany({ hq }));
    }
  }
  if (rule.relocatesTo) for (const city of others(CITIES, rule.relocatesTo)) add("relocation", { ...rule, relocatesTo: city });
  if (rule.availability) for (const availability of beside(AVAILABILITIES, rule.availability)) add("availability", { ...rule, availability });
  if (rule.payUnderK !== undefined) {
    const above = PAY_BANDS_K.find((edge) => edge > (rule.payUnderK ?? 0));
    if (above !== undefined) add("pay", { ...rule, payUnderK: payBandTopK(above) ?? Infinity });
  }
  if (rule.wantsNext) {
    const wanted = rule.wantsNext;
    for (const level of adjacentLevels([wanted.level])) add("next seat", { ...rule, wantsNext: { ...wanted, level } });
  }
  if (candidacy) {
    const withCandidacy = (changes: Partial<CandidacyCondition>) => ({ ...rule, candidacy: { ...candidacy, ...changes } });
    const { search } = candidacy;
    if (search.function) for (const f of others(FUNCTIONS, search.function)) add("search function", withCandidacy({ search: { ...search, function: f } }));
    if (search.level) for (const level of adjacentLevels([search.level])) add("search level", withCandidacy({ search: { ...search, level } }));
    const stage = SEARCH_STAGES.indexOf(candidacy.reached);
    const below = SEARCH_STAGES[stage - 1];
    if (below) add("stage reached", withCandidacy({ reached: below }));
    if (candidacy.notPlaced) add("placed", withCandidacy({ notPlaced: false }));
    if (candidacy.reason) for (const reason of others(REASONS, candidacy.reason)) add("reason", withCandidacy({ reason }));
    if ((candidacy.searches ?? 1) > 1) add("number of searches", withCandidacy({ searches: (candidacy.searches ?? 1) - 1 }));
  }
  return found;
}

const others = <T>(values: readonly T[], value: T): T[] => values.filter((other) => other !== value);
const beside = <T>(values: readonly T[], value: T): T[] => {
  const i = values.indexOf(value);
  return [values[i - 1], values[i + 1]].filter((other): other is T => other !== undefined);
};
// The levels just outside a set of consecutive levels: one below the lowest and one above the highest.
function adjacentLevels(levels: Level[]): Level[] {
  const indexes = levels.map((level) => LEVELS.indexOf(level));
  return [LEVELS[Math.min(...indexes) - 1], LEVELS[Math.max(...indexes) + 1]].filter((level): level is Level => level !== undefined);
}
