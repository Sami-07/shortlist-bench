import { createHash } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { answerKey, companyMatches, matchesRule, nearMisses, seatInWhen, type Brief, type CompanyCondition, type Rule } from "./briefs";
import type { Database } from "./db";
import {
  CITIES,
  FIRM_YEAR,
  HEADCOUNT_BANDS,
  INDUSTRIES,
  LEVELS,
  PAY_BANDS_K,
  payBandTopK,
  REASONS,
  REVENUE_BANDS,
  SEARCH_STAGES,
  type Availability,
  type Candidacy,
  type City,
  type CompanyFacts,
  type HeadcountBand,
  type Industry,
  type JobFunction,
  type Level,
  type Ownership,
  type PersonFacts,
  type Reason,
  type RevenueBand,
  type SearchFacts,
  type SearchStage,
  type Stage,
} from "./facts";
import { COMPANY_SUFFIXES, COMPANY_WORDS, FIRST_NAMES, LAST_NAMES, REAL_COMPANY_BLOCKLIST, RECRUITERS } from "./firm-lists";

// Companies and past searches are fixed universes, the same at every firm size, so a person's
// employers and the firm's history never depend on how many people are generated.
const COMPANY_COUNT = 3000;
const SEARCH_COUNT = 300;
// The size of the full firm. Each past search's placed person is drawn from these ids, so a
// smaller firm simply holds fewer of them.
export const FULL_SIZE = 20_000;
const FIRST_SEARCH_YEAR = 2014;
const EARLIEST_SEAT_YEAR = 1998;

// The firm's make-up. Every rate below is a base distribution of the whole firm, tuned so that
// each brief's answer key lands between 10 and 80 people at full size while the firm stays
// believable. None of them is set for a single brief.

// The firm's practice: AI infrastructure is a young, small sector and cybersecurity a small
// practice for this firm, so both hold far fewer companies than the big verticals.
const INDUSTRY_WEIGHTS: Record<Industry, number> = {
  fintech: 10,
  healthtech: 10,
  devtools: 7,
  cybersecurity: 1.8,
  "AI infrastructure": 3,
  "e-commerce": 10,
  "HR tech": 8,
  logistics: 9,
  edtech: 10,
  martech: 12,
  proptech: 9,
  insurtech: 9,
};
// Where companies of an industry cluster. A hub city is three times as likely as its base weight.
const INDUSTRY_HUBS: Partial<Record<Industry, City>> = {
  fintech: "New York",
  healthtech: "Boston",
  devtools: "San Francisco",
  cybersecurity: "Tel Aviv",
  "AI infrastructure": "San Francisco",
  "e-commerce": "Seattle",
  "HR tech": "Austin",
  logistics: "Chicago",
};
const CITY_WEIGHTS: Record<City, number> = {
  "San Francisco": 16,
  "New York": 15,
  Boston: 8,
  Austin: 6,
  Seattle: 6,
  Chicago: 5,
  Denver: 4,
  "Los Angeles": 6,
  Atlanta: 4,
  Toronto: 4,
  London: 9,
  Berlin: 4,
  Amsterdam: 3,
  Paris: 3,
  Dublin: 2,
  "Tel Aviv": 3,
  Singapore: 2,
};
const OWNERSHIP_WEIGHTS: [Ownership, number][] = [
  ["venture-backed", 58],
  ["private-equity-backed", 13],
  ["public", 12],
  ["bootstrapped", 14],
];
// A young sector is almost all venture money, mostly at early stages, and none of its companies is
// older than YOUNG_FOUNDED_FROM.
const YOUNG_INDUSTRIES: Industry[] = ["AI infrastructure"];
const YOUNG_FOUNDED_FROM = 2019;
const YOUNG_OWNERSHIP_WEIGHTS: [Ownership, number][] = [
  ["venture-backed", 88],
  ["private-equity-backed", 2],
  ["public", 3],
  ["bootstrapped", 7],
];
const VENTURE_STAGE_WEIGHTS: [Stage, number][] = [
  ["Seed", 18],
  ["Series A", 24],
  ["Series B", 22],
  ["Series C", 18],
  ["Series D+", 18],
];
const YOUNG_STAGE_WEIGHTS: [Stage, number][] = [
  ["Seed", 30],
  ["Series A", 30],
  ["Series B", 22],
  ["Series C", 12],
  ["Series D+", 6],
];
// The company's kind: its funding stage, or its ownership when it has no stage.
type CompanyKind = Stage | "private-equity-backed" | "bootstrapped";
// Founding years, so that nobody works at a company before it exists.
const FOUNDED: Record<CompanyKind, [number, number]> = {
  Seed: [2021, 2025],
  "Series A": [2019, 2024],
  "Series B": [2016, 2022],
  "Series C": [2013, 2020],
  "Series D+": [2009, 2018],
  Public: [1990, 2012],
  "private-equity-backed": [1995, 2016],
  bootstrapped: [1998, 2020],
};
// Weights over REVENUE_BANDS, by kind of company: a Seed company never has $500M of revenue.
const REVENUE_WEIGHTS: Record<CompanyKind, number[]> = {
  Seed: [95, 5, 0, 0, 0],
  "Series A": [60, 40, 0, 0, 0],
  "Series B": [15, 65, 20, 0, 0],
  "Series C": [0, 40, 45, 15, 0],
  "Series D+": [0, 10, 40, 45, 5],
  Public: [0, 0, 5, 45, 50],
  "private-equity-backed": [0, 35, 30, 30, 5],
  bootstrapped: [40, 45, 13, 2, 0],
};
// Weights over HEADCOUNT_BANDS, by revenue band.
const HEADCOUNT_WEIGHTS: Record<RevenueBand, number[]> = {
  "under $10M": [55, 45, 0, 0, 0, 0],
  "$10-50M": [0, 55, 45, 0, 0, 0],
  "$50-100M": [0, 10, 60, 30, 0, 0],
  "$100-500M": [0, 0, 20, 45, 35, 0],
  "over $500M": [0, 0, 0, 10, 60, 30],
};
// Shares of company records whose funding stage, ownership or revenue band the CRM is missing.
const MISSING_STAGE_RATE = 0.2;
const MISSING_OWNERSHIP_RATE = 0.1;
const MISSING_REVENUE_RATE = 0.25;

const FUNCTION_WEIGHTS: [JobFunction, number][] = [
  ["Engineering", 20],
  ["Product", 12],
  ["Sales", 20],
  ["Marketing", 15],
  ["Finance", 15],
  ["Customer Success", 13],
];
// The level of the seat people hold today. The firm tracks many directors as future leaders.
const CURRENT_LEVEL_WEIGHTS: [number, number][] = [
  [0, 46],
  [1, 35],
  [2, 7],
  [3, 2.5],
  [4, 4.5],
];
const SEAT_COUNT_WEIGHTS: [number, number][] = [
  [2, 22],
  [3, 34],
  [4, 28],
  [5, 16],
];
const CURRENT_TENURE_WEIGHTS: [number, number][] = [
  [0, 10],
  [1, 14],
  [2, 14],
  [3, 13],
  [4, 12],
  [5, 10],
  [6, 8],
  [7, 6],
];
const PAST_TENURE_WEIGHTS: [number, number][] = [
  [1, 8],
  [2, 18],
  [3, 22],
  [4, 20],
  [5, 14],
  [6, 10],
  [7, 8],
];
// Going back one seat, the chance it was one level lower. Careers never step down.
const STEP_UP_RATE = 0.5;
// The chance a person's next seat stays in the industry of their last one.
const INDUSTRY_STICKINESS = 0.6;
// The chance a person lives where their company is headquartered; the rest work remotely.
const LIVES_AT_HQ_RATE = 0.8;
// Relocation preferences are recorded for few people, and London is one of 17 cities.
const RELOCATION_RATE = 0.03;
const PAY_WEIGHTS: Record<Level, number[]> = {
  // Weights over PAY_BANDS_K: 150, 200, 250, 300, 350, 400, 500, 650.
  Director: [25, 45, 25, 5, 0, 0, 0, 0],
  "Senior Director": [0, 25, 45, 25, 5, 0, 0, 0],
  VP: [0, 0, 10, 37, 33, 20, 0, 0],
  SVP: [0, 0, 0, 0, 25, 50, 25, 0],
  "C-level": [0, 0, 0, 0, 0, 30, 45, 25],
};
// The seat wanted next: the same level, one up or two up, in the same function.
const NEXT_STEP_WEIGHTS: [number, number][] = [
  [0, 48],
  [1, 45],
  [2, 7],
];

// Past searches are mostly for leaders: a director seat is less likely to come from a search.
const SEARCH_LEVEL_ACCEPT: Record<Level, number> = { Director: 0.05, "Senior Director": 0.1, VP: 1, SVP: 0.8, "C-level": 1 };
// The chance an eligible person was a candidate in a search, by the search's level. Fewer people
// are eligible for senior searches, so each is likelier to be approached.
const CANDIDACY_RATE: Record<Level, number> = { Director: 0.0012, "Senior Director": 0.0018, VP: 0.0024, SVP: 0.005, "C-level": 0.01 };
const STAGE_WEIGHTS: [SearchStage, number][] = [
  ["contacted", 38],
  ["screened", 26],
  ["interviewed", 18],
  ["shortlisted", 11],
  ["finalist", 7],
];
// Weights over REASONS (compensation, location, timing, client chose someone else, candidate
// withdrew) by the stage a candidacy reached.
const REASON_WEIGHTS: Record<Exclude<SearchStage, "placed">, number[]> = {
  contacted: [15, 12, 50, 0, 23],
  screened: [25, 15, 25, 10, 25],
  interviewed: [20, 10, 10, 40, 20],
  shortlisted: [20, 8, 7, 50, 15],
  finalist: [20, 8, 7, 50, 15],
};

// Share of people given planted facts for one brief: a true match or a near-miss that fails
// exactly one condition. Planting only shapes the data: who is in an answer key is still decided
// by running the rule over the finished hidden facts.
const PLANT_RATE = 0.1;
const PLANT_MATCH_RATE = 0.4;

const TITLE_VARIANT_RATE = 0.5;
// A profile is stale when the person's newest seat is missing from it. A recent move is far more
// likely to be missing, so the chance is high for a seat started since STALE_RECENT_FROM.
const STALE_RECENT_RATE = 0.32;
const STALE_OLDER_RATE = 0.03;
const STALE_RECENT_FROM = FIRM_YEAR - 2;

export type VisibleCompany = {
  id: number;
  name: string;
  industry: Industry;
  stage: Stage | null;
  ownership: Ownership | null;
  revenue: RevenueBand | null;
  headcount: HeadcountBand;
  hq: City;
};
export type WorkRow = { companyId: number; title: string; startYear: number; endYear: number | null };
// One short line per candidacy, as a CRM's past-search entry would read, dated by the search's year.
export type PastSearchEntry = { searchId: number; year: number; text: string };
export type VisiblePerson = {
  id: number;
  name: string;
  headline: string;
  location: City;
  workHistory: WorkRow[];
  pastSearches: PastSearchEntry[];
};

// A hidden fact a note will carry. Seats are numbered from 1 in the person's hidden seats.
export type NoteFact =
  | { kind: "seat"; seat: number }
  | { kind: "relocation" }
  | { kind: "availability" }
  | { kind: "pay" }
  | { kind: "next seat" }
  | { kind: "company"; companyId: number; attribute: "stage" | "ownership" | "revenue" }
  | { kind: "candidacy"; searchId: number };

// The plan for one note: when a recruiter wrote it, whether it is a note or a call summary, which
// recruiter (an index into RECRUITERS) and which hidden facts it carries. No text is written here.
export type PlannedNote = { seq: number; writtenOn: string; kind: "note" | "call"; recruiter: number; facts: NoteFact[] };

// Which brief a planted person was built for, and the one condition a near-miss was built to
// fail (null for a planted match). Kept for measuring the firm, never written to the database.
export type Plant = { personId: number; briefId: string; broken: string | null };

export type Firm = {
  seed: number;
  companies: CompanyFacts[];
  searches: SearchFacts[];
  people: PersonFacts[];
  notePlans: PlannedNote[][];
  visible: { companies: VisibleCompany[]; people: VisiblePerson[] };
  plants: Plant[];
};

// A career while it is built: one function, and seats with levels as indexes into LEVELS.
type DraftSeat = { level: number; companyId: number; startYear: number; endYear: number | null };
type Career = { function: JobFunction; seats: DraftSeat[] };

// Companies in order of founding, with their founding years, so the companies open in a year are
// a prefix of the list.
type ByFounding = { companies: CompanyFacts[]; years: number[] };

type Context = {
  seed: number;
  companies: CompanyFacts[];
  founded: Map<number, number>;
  byFounding: ByFounding;
  byIndustry: Map<Industry, ByFounding>;
  companyById: Map<number, CompanyFacts>;
  searches: SearchFacts[];
  searchById: Map<number, SearchFacts>;
  placements: Map<number, number>;
  briefs: Brief[];
  pools: Map<string, CompanyFacts[]>;
};

export function generateFirm({ seed, size, briefs }: { seed: number; size: number; briefs: Brief[] }): Firm {
  const companies: CompanyFacts[] = [];
  const founded = new Map<number, number>();
  for (let id = 1; id <= COMPANY_COUNT; id++) {
    const { company, foundedYear } = generateCompany(seed, id);
    companies.push(company);
    founded.set(id, foundedYear);
  }
  const sortByFounding = (list: CompanyFacts[]): ByFounding => {
    const sorted = list.toSorted((a, b) => (founded.get(a.id) ?? 0) - (founded.get(b.id) ?? 0) || a.id - b.id);
    return { companies: sorted, years: sorted.map((company) => founded.get(company.id) ?? FIRM_YEAR) };
  };
  const context: Context = {
    seed,
    companies,
    founded,
    byFounding: sortByFounding(companies),
    byIndustry: new Map(INDUSTRIES.map((industry) => [industry, sortByFounding(companies.filter((c) => c.industry === industry))])),
    companyById: new Map(companies.map((company) => [company.id, company])),
    searches: [],
    searchById: new Map(),
    placements: new Map(),
    briefs,
    pools: new Map(),
  };
  for (const brief of briefs) {
    if (brief.rule.seat?.company && companyPool(context, brief.rule.seat.company).length === 0) {
      throw new Error(`Brief ${brief.id} matches no company, so nobody can be planted for it`);
    }
  }
  generateSearches(context);

  const people: PersonFacts[] = [];
  const plants: Plant[] = [];
  for (let id = 1; id <= size; id++) {
    const { person, plant } = generatePerson(context, id);
    people.push(person);
    if (plant) plants.push(plant);
  }

  const names = companyNames(seed);
  const visibleCompanies = companies.map((company, index) => visibleCompany(seed, company, names[index] ?? ""));
  const companyById = new Map(visibleCompanies.map((company) => [company.id, company]));
  const searchById = new Map(context.searches.map((search) => [search.id, search]));
  const visiblePeople = people.map((person) => visiblePerson(seed, person, companyById, searchById));
  const notePlans = people.map((person, i) => planNotes(seed, person, visiblePeople[i], companies, visibleCompanies, searchById));
  return {
    seed,
    companies,
    searches: context.searches,
    people,
    notePlans,
    visible: { companies: visibleCompanies, people: visiblePeople },
    plants,
  };
}

function generateCompany(seed: number, id: number): { company: CompanyFacts; foundedYear: number } {
  const industry = randomFor(seed, "company", id, "industry").weighted(INDUSTRIES.map((industry) => [industry, INDUSTRY_WEIGHTS[industry]]));
  const young = YOUNG_INDUSTRIES.includes(industry);
  const ownership = randomFor(seed, "company", id, "ownership").weighted(young ? YOUNG_OWNERSHIP_WEIGHTS : OWNERSHIP_WEIGHTS);
  const stage: Stage | null =
    ownership === "public"
      ? "Public"
      : ownership === "venture-backed"
        ? randomFor(seed, "company", id, "stage").weighted(young ? YOUNG_STAGE_WEIGHTS : VENTURE_STAGE_WEIGHTS)
        : null;
  const kind: CompanyKind = stage ?? (ownership === "private-equity-backed" ? "private-equity-backed" : "bootstrapped");
  const revenue = randomFor(seed, "company", id, "revenue").weighted(zip(REVENUE_BANDS, REVENUE_WEIGHTS[kind]));
  const headcount = randomFor(seed, "company", id, "headcount").weighted(zip(HEADCOUNT_BANDS, HEADCOUNT_WEIGHTS[revenue]));
  const hub = INDUSTRY_HUBS[industry];
  const hq = randomFor(seed, "company", id, "hq").weighted(
    CITIES.map((city): [City, number] => [city, CITY_WEIGHTS[city] * (city === hub ? 3 : 1)]),
  );
  const [from, to] = FOUNDED[kind];
  const foundedYear = randomFor(seed, "company", id, "founded").int(young ? Math.max(from, YOUNG_FOUNDED_FROM) : from, Math.max(to, YOUNG_FOUNDED_FROM));
  return { company: { id, industry, stage, ownership, revenue, headcount, hq }, foundedYear };
}

// Each past search is the search that filled one real seat: its placed person is drawn from the
// full firm's ids, and the search is that person's seat, so a placement always agrees with the
// person's seats. Directors are rarely placed through a search.
function generateSearches(context: Context): void {
  const taken = new Set<number>();
  for (let id = 1; id <= SEARCH_COUNT; id++) {
    const random = randomFor(context.seed, "search", id);
    for (;;) {
      const personId = random.int(1, FULL_SIZE);
      if (taken.has(personId)) continue;
      const career = naturalCareer(context, personId);
      const seats = career.seats.filter((seat) => seat.startYear >= FIRST_SEARCH_YEAR);
      if (seats.length === 0) continue;
      const seat = random.pick(seats);
      const level = LEVELS[seat.level];
      if (!random.chance(SEARCH_LEVEL_ACCEPT[level])) continue;
      taken.add(personId);
      context.placements.set(personId, id);
      const search = { id, function: career.function, level, companyId: seat.companyId, year: seat.startYear };
      context.searches.push(search);
      context.searchById.set(id, search);
      break;
    }
  }
}

// A person's career before any planting: one function, seats built from today backwards, each
// one a step up or level with the one before.
function naturalCareer(context: Context, id: number): Career {
  const random = randomFor(context.seed, "person", id, "career");
  const jobFunction = random.weighted(FUNCTION_WEIGHTS);
  const seatCount = random.weighted(SEAT_COUNT_WEIGHTS);
  let level = random.weighted(CURRENT_LEVEL_WEIGHTS);
  let startYear = FIRM_YEAR - random.weighted(CURRENT_TENURE_WEIGHTS);
  const seats: DraftSeat[] = [{ level, companyId: 0, startYear, endYear: null }];
  while (seats.length < seatCount) {
    const endYear = startYear;
    startYear = endYear - random.weighted(PAST_TENURE_WEIGHTS);
    if (startYear < EARLIEST_SEAT_YEAR) break;
    if (random.chance(STEP_UP_RATE)) level = Math.max(0, level - 1);
    seats.unshift({ level, companyId: 0, startYear, endYear });
  }

  // Each seat is at a company that existed when it began, so young sectors hold few older seats.
  // A move mostly stays in the industry of the last seat.
  seats.forEach((seat, i) => {
    const previous = seats[i - 1]?.companyId;
    const previousIndustry = previous === undefined ? undefined : context.companies[previous - 1]?.industry;
    const sameIndustry = previousIndustry && random.chance(INDUSTRY_STICKINESS) ? context.byIndustry.get(previousIndustry) : undefined;
    const sticky = sameIndustry && openCount(sameIndustry, seat.startYear) > 1 ? sameIndustry : undefined;
    const list = sticky ?? context.byFounding;
    const open = Math.max(2, openCount(list, seat.startYear));
    let company = list.companies[random.int(0, open - 1)];
    while (company?.id === previous) company = list.companies[random.int(0, open - 1)];
    if (!company) throw new Error(`No company for a seat starting in ${seat.startYear}`);
    seat.companyId = company.id;
  });
  return { function: jobFunction, seats };
}

// How many companies of the list were founded by the year.
function openCount(list: ByFounding, year: number): number {
  let low = 0;
  let high = list.years.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((list.years[middle] ?? Infinity) <= year) low = middle + 1;
    else high = middle;
  }
  return low;
}

function generatePerson(context: Context, id: number): { person: PersonFacts; plant: Plant | null } {
  const { seed } = context;
  const natural = naturalCareer(context, id);
  const placedIn = context.placements.get(id);
  const unplanted = { person: buildPerson(context, id, natural, placedIn, null), plant: null };

  // Planting. A placed person is never planted, so their seats keep agreeing with their placement.
  const random = randomFor(seed, "person", id, "plant");
  if (placedIn !== undefined || context.briefs.length === 0 || !random.chance(PLANT_RATE)) return unplanted;
  const brief = random.pick(context.briefs);
  // A near-miss breaks one condition, chosen evenly among the brief's conditions, then one of that
  // condition's neighbouring values. Being placed cannot be planted: placements come only from
  // past searches.
  const neighbours = nearMisses(brief.rule).filter((neighbour) => neighbour.condition !== "placed");
  const conditions = [...new Set(neighbours.map((neighbour) => neighbour.condition))];
  const condition = random.chance(PLANT_MATCH_RATE) ? null : random.pick(conditions);
  const broken = condition === null ? null : random.pick(neighbours.filter((neighbour) => neighbour.condition === condition));
  const target = broken ? broken.rule : brief.rule;
  const planted = plantCareer(context, natural, target, broken ? brief.rule : null, condition, random);
  if (!planted) return unplanted;
  const person = buildPerson(context, id, planted.career, placedIn, { target, random, candidacies: planted.candidacies });

  // A plant is kept only if it came out as intended: a match matches, and a near-miss fails the
  // brief while matching the neighbour, so it fails for exactly the one reason. Otherwise the
  // person stays as they naturally were.
  const index = { companies: context.companyById, searches: context.searchById };
  const intended = broken
    ? !matchesRule(brief.rule, person, index) && matchesRule(broken.rule, person, index)
    : matchesRule(brief.rule, person, index);
  return intended ? { person, plant: { personId: id, briefId: brief.id, broken: condition } } : unplanted;
}

// The person's hidden facts from their career: where they live and would move, their
// availability, expected pay and the seat they want next, drawn for the career's current seat,
// then their candidacies. A plant then sets the facts its target rule names.
function buildPerson(
  context: Context,
  id: number,
  career: Career,
  placedIn: number | undefined,
  plant: { target: Rule; random: Random; candidacies: Candidacy[] } | null,
): PersonFacts {
  const { seed } = context;
  const seats = career.seats.map((seat) => ({
    function: career.function,
    level: LEVELS[seat.level],
    companyId: seat.companyId,
    startYear: seat.startYear,
    endYear: seat.endYear,
  }));
  const current = career.seats[career.seats.length - 1];
  const currentCompany = context.companies[current.companyId - 1];

  let location = randomFor(seed, "person", id, "location").chance(LIVES_AT_HQ_RATE)
    ? currentCompany.hq
    : randomFor(seed, "person", id, "remote-city").weighted(CITIES.map((city) => [city, CITY_WEIGHTS[city]]));
  const relocation = randomFor(seed, "person", id, "relocation");
  let relocatesTo: City[] = [];
  if (relocation.chance(RELOCATION_RATE)) {
    const options = CITIES.filter((city) => city !== location);
    const first = relocation.pick(options);
    relocatesTo = relocation.chance(0.3) ? [first, relocation.pick(options.filter((city) => city !== first))] : [first];
  }
  // Someone who started their seat in the last year is rarely looking.
  const tenure = FIRM_YEAR - current.startYear;
  let availability = randomFor(seed, "person", id, "availability").weighted<Availability>(
    tenure <= 1
      ? [
          ["settled", 70],
          ["open", 24],
          ["actively looking", 6],
        ]
      : [
          ["settled", 48],
          ["open", 37],
          ["actively looking", 15],
        ],
  );
  let payFromK = randomFor(seed, "person", id, "pay").weighted(zip(PAY_BANDS_K, PAY_WEIGHTS[LEVELS[current.level]]));
  const step = randomFor(seed, "person", id, "next-seat").weighted(NEXT_STEP_WEIGHTS);
  let wantsNext = { function: career.function, level: LEVELS[Math.min(LEVELS.length - 1, current.level + step)] };

  if (plant) {
    const { target, random } = plant;
    if (target.relocatesTo) {
      const city = target.relocatesTo;
      relocatesTo = [city];
      if (location === city) location = random.pick(CITIES.filter((other) => other !== city));
    }
    if (target.availability) availability = target.availability;
    if (target.wantsNext) wantsNext = target.wantsNext;
    if (target.payUnderK !== undefined) {
      // The highest band under the limit: for a near-miss neighbour, the band just over the brief's.
      const limit = target.payUnderK;
      const band = PAY_BANDS_K.filter((edge) => (payBandTopK(edge) ?? Infinity) <= limit).at(-1);
      if (band === undefined) throw new Error(`No pay band is under ${limit}k`);
      payFromK = band;
    }
  }

  // Candidacies: every past search the person suits at the time may have approached them.
  const candidacies: Candidacy[] = [];
  const approach = randomFor(seed, "person", id, "candidacies");
  for (const search of context.searches) {
    if (search.id === placedIn) {
      candidacies.push({ searchId: search.id, stage: "placed", reason: null });
      continue;
    }
    if (!suits(career, search) || !approach.chance(CANDIDACY_RATE[search.level])) continue;
    const stage = approach.weighted(STAGE_WEIGHTS);
    candidacies.push({ searchId: search.id, stage, reason: reasonFor(approach, stage) });
  }
  for (const planted of plant?.candidacies ?? []) {
    const existing = candidacies.findIndex((candidacy) => candidacy.searchId === planted.searchId);
    if (existing >= 0) candidacies[existing] = planted;
    else candidacies.push(planted);
  }
  candidacies.sort((a, b) => a.searchId - b.searchId);

  return { id, seats, location, relocatesTo, availability, payFromK, wantsNext, candidacies };
}

type PlantedCareer = { career: Career; candidacies: Candidacy[] };

// Rebuilds a natural career so it satisfies `target`, a brief's rule or one of its near-miss
// neighbours. For a near-miss, `original` is the brief's rule: the seat chosen for a broken time
// condition must then fail the original one. Returns null when this career cannot carry the plant.
function plantCareer(
  context: Context,
  natural: Career,
  target: Rule,
  original: Rule | null,
  broken: string | null,
  random: Random,
): PlantedCareer | null {
  const career: Career = { function: natural.function, seats: natural.seats.map((seat) => ({ ...seat })) };
  const { seat, candidacy } = target;
  if (seat) {
    if (seat.function) career.function = seat.function;
    const avoid = broken === "years" || broken === "current" ? original?.seat?.when : undefined;
    const options = career.seats.flatMap((held, i) => (seatInWhen(seat.when, held) && !(avoid && seatInWhen(avoid, held)) ? [i] : []));
    if (options.length === 0) return null;
    const pinned = random.pick(options);
    if (seat.levels) pinLevel(career, pinned, LEVELS.indexOf(random.pick(seat.levels)), random);
    if (seat.company) {
      const held = career.seats[pinned];
      const neighbours = [career.seats[pinned - 1]?.companyId, career.seats[pinned + 1]?.companyId];
      const pool = companyPool(context, seat.company).filter(
        (company) => (context.founded.get(company.id) ?? FIRM_YEAR) <= held.startYear && !neighbours.includes(company.id),
      );
      if (pool.length === 0) return null;
      held.companyId = random.pick(pool).id;
    }
  }

  const candidacies: Candidacy[] = [];
  if (candidacy) {
    if (candidacy.search.function) career.function = candidacy.search.function;
    // Without a seat condition the person's levels may move to suit the search, as a planted seat's
    // would; with one, only searches the planted career already suits are used.
    const adjustable = !seat;
    const options = context.searches.filter(
      (search) =>
        (candidacy.search.function === undefined || search.function === candidacy.search.function) &&
        (candidacy.search.level === undefined || search.level === candidacy.search.level) &&
        (adjustable ? search.function === career.function && seatIndexAt(career, search.year) >= 0 : suits(career, search)),
    );
    const chosen: SearchFacts[] = [];
    for (let n = candidacy.searches ?? 1; n > 0; n--) {
      const remaining = options.filter((search) => !chosen.includes(search));
      if (remaining.length === 0) return null;
      chosen.push(random.pick(remaining));
    }
    for (const search of chosen) {
      const i = seatIndexAt(career, search.year);
      const level = LEVELS.indexOf(search.level);
      const held = career.seats[i];
      if (held.level > level) pinLevel(career, i, level, random);
      else if (held.level < level - 2) pinLevel(career, i, level - 2, random);
    }
    if (!chosen.every((search) => suits(career, search))) return null;
    for (const search of chosen) {
      const stage: SearchStage =
        broken === "stage reached"
          ? candidacy.reached
          : random.weighted(STAGE_WEIGHTS.filter(([stage]) => SEARCH_STAGES.indexOf(stage) >= SEARCH_STAGES.indexOf(candidacy.reached)));
      candidacies.push({ searchId: search.id, stage, reason: candidacy.reason ?? reasonFor(random, stage) });
    }
  }
  return { career, candidacies };
}

// Sets one seat's level and redraws the levels around it with the same steps natural careers take
// (level or one up per move), so a planted career has the same shape as anyone else's.
function pinLevel(career: Career, pinned: number, level: number, random: Random): void {
  const { seats } = career;
  if (seats[pinned]?.level === level) return;
  seats.forEach((seat, i) => {
    if (i === pinned) seat.level = level;
  });
  for (let i = pinned - 1; i >= 0; i--) {
    seats[i].level = Math.max(0, seats[i + 1].level - (random.chance(STEP_UP_RATE) ? 1 : 0));
  }
  for (let i = pinned + 1; i < seats.length; i++) {
    seats[i].level = Math.min(LEVELS.length - 1, seats[i - 1].level + (random.chance(STEP_UP_RATE) ? 1 : 0));
  }
}

// The seat held in a year: the latest one started by then. A seat that ends in a year shares it
// with the next, which counts as the one held.
function seatIndexAt(career: Career, year: number): number {
  return career.seats.findLastIndex((seat) => seat.startYear <= year);
}

// Whether a past search could have approached this person: same function, at the search's level
// or up to two below at the time, not working at the client (a client's staff are off limits),
// and not someone who joined the client that year, which would read as a placement.
function suits(career: Career, search: SearchFacts): boolean {
  if (career.function !== search.function) return false;
  const i = seatIndexAt(career, search.year);
  const held = career.seats[i];
  if (!held) return false;
  const level = LEVELS.indexOf(search.level);
  if (held.level > level || held.level < level - 2) return false;
  if (held.companyId === search.companyId) return false;
  return !career.seats.some((seat) => seat.companyId === search.companyId && seat.startYear === search.year);
}

function reasonFor(random: Random, stage: SearchStage): Reason {
  if (stage === "placed") throw new Error("A placed candidacy has no reason");
  return random.weighted(zip(REASONS, REASON_WEIGHTS[stage]));
}

function companyPool(context: Context, condition: CompanyCondition): CompanyFacts[] {
  const key = JSON.stringify(condition);
  let pool = context.pools.get(key);
  if (!pool) {
    pool = context.companies.filter((company) => companyMatches(condition, company));
    context.pools.set(key, pool);
  }
  return pool;
}

function visibleCompany(seed: number, company: CompanyFacts, name: string): VisibleCompany {
  const missing = (attribute: string, rate: number) => randomFor(seed, "company", company.id, "visible", attribute).chance(rate);
  return {
    id: company.id,
    name,
    industry: company.industry,
    stage: company.stage === null || missing("stage", MISSING_STAGE_RATE) ? null : company.stage,
    ownership: missing("ownership", MISSING_OWNERSHIP_RATE) ? null : company.ownership,
    revenue: missing("revenue", MISSING_REVENUE_RATE) ? null : company.revenue,
    headcount: company.headcount,
    hq: company.hq,
  };
}

// Whether the person's profile is stale: their newest seat is missing from it, so their old seat
// still reads as current. The newest seat is then carried by a note.
export function isStale(seed: number, person: PersonFacts): boolean {
  const current = person.seats.at(-1);
  if (!current || person.seats.length < 2) return false;
  const rate = current.startYear >= STALE_RECENT_FROM ? STALE_RECENT_RATE : STALE_OLDER_RATE;
  return randomFor(seed, "person", person.id, "stale").chance(rate);
}

function visiblePerson(
  seed: number,
  person: PersonFacts,
  companies: Map<number, VisibleCompany>,
  searches: Map<number, SearchFacts>,
): VisiblePerson {
  const firstName = randomFor(seed, "person", person.id, "first-name").pick(FIRST_NAMES);
  const lastName = randomFor(seed, "person", person.id, "last-name").pick(LAST_NAMES);
  const shown = isStale(seed, person) ? person.seats.slice(0, -1) : person.seats;
  const workHistory = shown.map((seat, i): WorkRow => {
    const variants = titleVariants(seat.function, seat.level);
    const titles = randomFor(seed, "person", person.id, "title", i);
    const title = titles.chance(TITLE_VARIANT_RATE) ? titles.pick(variants.slice(1)) : variants[0];
    return { companyId: seat.companyId, title, startYear: seat.startYear, endYear: i === shown.length - 1 ? null : seat.endYear };
  });
  const current = workHistory.at(-1);
  if (!current) throw new Error(`Person ${person.id} has no seats`);
  const headline = `${current.title} at ${companies.get(current.companyId)?.name}`;
  const pastSearches = person.candidacies.map((candidacy): PastSearchEntry => {
    const search = searches.get(candidacy.searchId);
    if (!search) throw new Error(`Person ${person.id} has a candidacy in unknown search ${candidacy.searchId}`);
    const client = companies.get(search.companyId)?.name ?? "";
    return { searchId: search.id, year: search.year, text: pastSearchLine(seed, person.id, search, client, candidacy) };
  });
  return { id: person.id, name: `${firstName} ${lastName}`, headline, location: person.location, workHistory, pastSearches };
}

// The words a recruiter uses in a past-search entry. Every phrase names exactly one stage or one
// reason, so the line always holds the stage reached, the outcome and the reason.
export const STAGE_PHRASES: Record<SearchStage, string[]> = {
  contacted: ["contacted", "reached out", "initial outreach"],
  screened: ["screened", "phone screen done", "screening call"],
  interviewed: ["interviewed", "interviewed with client", "client interviews"],
  shortlisted: ["shortlisted", "made the shortlist", "on client shortlist"],
  finalist: ["finalist", "final round", "final two"],
  placed: ["placed", "PLACED", "placed, accepted offer"],
};
export const REASON_PHRASES: Record<Reason, string[]> = {
  compensation: ["comp", "compensation gap", "salary expectations too high"],
  location: ["location", "wouldn't relocate", "location didn't work"],
  timing: ["timing", "bad timing", "timing wasn't right"],
  "client chose someone else": ["client chose another candidate", "client went with someone else", "client picked another candidate"],
  "candidate withdrew": ["withdrew", "candidate pulled out", "candidate withdrew"],
};

function pastSearchLine(seed: number, personId: number, search: SearchFacts, client: string, candidacy: Candidacy): string {
  const random = randomFor(seed, "person", personId, "past-search", search.id);
  const role = random.pick(titleVariants(search.function, search.level));
  const stage = random.pick(STAGE_PHRASES[candidacy.stage]);
  const outcome = candidacy.reason
    ? random.pick([
        (reason: string) => `, not placed: ${reason}`,
        (reason: string) => ` (not placed, ${reason})`,
        (reason: string) => ` / ${reason}, not placed`,
      ])(random.pick(REASON_PHRASES[candidacy.reason]))
    : "";
  return random.pick([
    () => `${search.year} · ${role} search for ${client} · ${stage}${outcome}`,
    () => `${client} – ${role} (${search.year}): ${stage}${outcome}`,
    () => `${role}, ${client}, ${search.year}. ${stage}${outcome}`,
  ])();
}

// Notes are dated up to the end of November in the firm's year.
const LAST_NOTE_MONTH = 11;

// Decides, for each of a person's 2 to 4 notes, its date and the hidden facts it carries:
// - Facts about now go in recent notes, dated in the last two years and not before the current
//   seat began: availability, expected pay, the seat wanted next, relocation if any, the newest
//   seat when the profile is stale, and any company attribute the CRM is missing for a company the
//   person worked at.
// - Any remaining notes are older ones, each carrying one fact from its own year: a past search
//   the person was part of, or a seat they held then.
function planNotes(
  seed: number,
  person: PersonFacts,
  visible: VisiblePerson | undefined,
  companies: CompanyFacts[],
  visibleCompanies: VisibleCompany[],
  searches: Map<number, SearchFacts>,
): PlannedNote[] {
  if (!visible) throw new Error(`Person ${person.id} has no visible record`);
  const random = randomFor(seed, "person", person.id, "notes");
  const current = person.seats.at(-1);
  if (!current) throw new Error(`Person ${person.id} has no seats`);

  const recent: NoteFact[] = [{ kind: "availability" }, { kind: "pay" }, { kind: "next seat" }];
  if (person.relocatesTo.length > 0) recent.push({ kind: "relocation" });
  if (visible.workHistory.length < person.seats.length) recent.push({ kind: "seat", seat: person.seats.length });
  for (const companyId of new Set(person.seats.map((seat) => seat.companyId))) {
    const truth = companies[companyId - 1];
    const shown = visibleCompanies[companyId - 1];
    if (truth.stage !== null && shown.stage === null) recent.push({ kind: "company", companyId, attribute: "stage" });
    if (shown.ownership === null) recent.push({ kind: "company", companyId, attribute: "ownership" });
    if (shown.revenue === null) recent.push({ kind: "company", companyId, attribute: "revenue" });
  }
  shuffle(random, recent);

  const older: { fact: NoteFact; year: number }[] = [
    ...person.candidacies.map((candidacy) => ({
      fact: { kind: "candidacy", searchId: candidacy.searchId } as const,
      year: searches.get(candidacy.searchId)?.year ?? FIRM_YEAR,
    })),
    ...person.seats.slice(0, -1).map((seat, i) => ({
      fact: { kind: "seat", seat: i + 1 } as const,
      year: random.int(seat.startYear, (seat.endYear ?? FIRM_YEAR) - 1),
    })),
  ];
  shuffle(random, older);

  const recentCount = Math.min(4, Math.ceil(recent.length / 3));
  const noteCount = Math.max(recentCount, random.int(2, 4));
  const olderCount = Math.min(noteCount - recentCount, older.length);
  const recentNotes = Math.max(recentCount, noteCount - olderCount);
  const firstRecentYear = Math.max(FIRM_YEAR - 1, current.startYear);

  const notes: Omit<PlannedNote, "seq">[] = [];
  for (let i = 0; i < recentNotes; i++) {
    notes.push({
      writtenOn: noteDate(random, random.int(firstRecentYear, FIRM_YEAR)),
      kind: random.pick(["note", "call"] as const),
      recruiter: random.int(0, RECRUITERS.length - 1),
      facts: recent.filter((_, j) => j % recentNotes === i),
    });
  }
  for (const { fact, year } of older.slice(0, olderCount)) {
    notes.push({
      writtenOn: noteDate(random, year),
      kind: random.pick(["note", "call"] as const),
      recruiter: random.int(0, RECRUITERS.length - 1),
      facts: [fact],
    });
  }
  return notes.sort((a, b) => a.writtenOn.localeCompare(b.writtenOn)).map((note, i) => ({ seq: i + 1, ...note }));
}

function noteDate(random: Random, year: number): string {
  const month = random.int(1, year === FIRM_YEAR ? LAST_NOTE_MONTH : 12);
  const day = random.int(1, 28);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// How a note fact is stored: "availability", "pay", "next_seat", "relocation", "seat:<n>",
// "company:<company id>:<stage|ownership|revenue>" or "candidacy:<search id>".
export function factCode(fact: NoteFact): string {
  switch (fact.kind) {
    case "seat":
      return `seat:${fact.seat}`;
    case "company":
      return `company:${fact.companyId}:${fact.attribute}`;
    case "candidacy":
      return `candidacy:${fact.searchId}`;
    case "next seat":
      return "next_seat";
    default:
      return fact.kind;
  }
}

// Replaces the firm in the database: hidden facts, note plan, visible record and answer keys
// together. It deletes only tables the generator itself fills, never stored runs or the spend ledger.
export async function writeFirm(db: Kysely<Database>, firm: Firm, briefs: Brief[]): Promise<void> {
  const companies = new Map(firm.visible.companies.map((company) => [company.id, company]));
  await db.transaction().execute(async (trx) => {
    for (const table of [
      "hidden.answer_key",
      "hidden.note_plan",
      "hidden.candidacy",
      "hidden.seat",
      "hidden.person",
      "hidden.search",
      "hidden.company",
      "hidden.firm",
      "visible.chunk",
      "visible.work_history",
      "visible.person",
      "visible.company",
    ]) {
      await sql`delete from ${sql.table(table)}`.execute(trx);
    }

    await trx.insertInto("hidden.firm").values({ seed: firm.seed, people: firm.people.length }).execute();
    for (const rows of batches(firm.companies)) await trx.insertInto("hidden.company").values(rows).execute();
    const searches = firm.searches.map(({ id, function: f, level, companyId, year }) => ({ id, function: f, level, company_id: companyId, year }));
    for (const rows of batches(searches)) await trx.insertInto("hidden.search").values(rows).execute();
    const people = firm.people.map((person) => ({
      id: person.id,
      location: person.location,
      relocates_to: person.relocatesTo,
      availability: person.availability,
      pay_from_k: person.payFromK,
      next_function: person.wantsNext.function,
      next_level: person.wantsNext.level,
    }));
    for (const rows of batches(people)) await trx.insertInto("hidden.person").values(rows).execute();
    const seats = firm.people.flatMap((person) =>
      person.seats.map((seat, i) => ({
        person_id: person.id,
        seq: i + 1,
        function: seat.function,
        level: seat.level,
        company_id: seat.companyId,
        start_year: seat.startYear,
        end_year: seat.endYear,
      })),
    );
    for (const rows of batches(seats)) await trx.insertInto("hidden.seat").values(rows).execute();
    const candidacies = firm.people.flatMap((person) =>
      person.candidacies.map((candidacy) => ({
        person_id: person.id,
        search_id: candidacy.searchId,
        stage: candidacy.stage,
        reason: candidacy.reason,
      })),
    );
    for (const rows of batches(candidacies)) await trx.insertInto("hidden.candidacy").values(rows).execute();
    const notes = firm.people.flatMap((person, i) =>
      (firm.notePlans[i] ?? []).map((note) => ({
        person_id: person.id,
        seq: note.seq,
        written_on: note.writtenOn,
        kind: note.kind,
        recruiter: note.recruiter,
        facts: note.facts.map(factCode),
      })),
    );
    for (const rows of batches(notes)) await trx.insertInto("hidden.note_plan").values(rows).execute();
    const keys = briefs.flatMap((brief) => answerKey(brief.rule, firm).map((id) => ({ brief_id: brief.id, person_id: id })));
    for (const rows of batches(keys)) await trx.insertInto("hidden.answer_key").values(rows).execute();

    for (const rows of batches(firm.visible.companies)) await trx.insertInto("visible.company").values(rows).execute();
    const visiblePeople = firm.visible.people.map(({ id, name, headline, location }) => ({ id, name, headline, location }));
    for (const rows of batches(visiblePeople)) await trx.insertInto("visible.person").values(rows).execute();
    const workHistory = firm.visible.people.flatMap((person) =>
      person.workHistory.map((row, i) => ({
        person_id: person.id,
        seq: i + 1,
        company_id: row.companyId,
        title: row.title,
        start_year: row.startYear,
        end_year: row.endYear,
      })),
    );
    for (const rows of batches(workHistory)) await trx.insertInto("visible.work_history").values(rows).execute();
    const chunks = firm.visible.people.flatMap((person) => {
      const currentTitle = person.workHistory.at(-1)?.title ?? "";
      return [
        { person_id: person.id, kind: "profile" as const, body: profileChunk(person, companies) },
        ...person.pastSearches.map((entry) => ({
          person_id: person.id,
          kind: "past_search" as const,
          body: `${person.name} · ${currentTitle} · past search · ${entry.year}\n${entry.text}`,
        })),
      ];
    });
    for (const rows of batches(chunks)) await trx.insertInto("visible.chunk").values(rows).execute();
  });
}

// The profile chunk: a context line, the headline, the location, then the whole visible work
// history, newest first, with what the CRM's company record shows next to each job.
function profileChunk(person: VisiblePerson, companies: Map<number, VisibleCompany>): string {
  const jobs = person.workHistory.toReversed().map((row) => {
    const company = companies.get(row.companyId);
    if (!company) throw new Error(`Person ${person.id} worked at unknown company ${row.companyId}`);
    const details = [
      company.industry,
      company.stage,
      company.ownership,
      company.revenue && `${company.revenue} revenue`,
      `${company.headcount} people`,
      `HQ ${company.hq}`,
    ].filter(Boolean);
    return `${row.title}, ${company.name} (${details.join(", ")}), ${row.startYear} to ${row.endYear ?? "present"}`;
  });
  const currentTitle = person.workHistory.at(-1)?.title ?? "";
  return [`${person.name} · ${currentTitle} · profile · ${FIRM_YEAR}`, person.headline, `Location: ${person.location}`, "Work history:", ...jobs].join(
    "\n",
  );
}

function* batches<T>(rows: T[], size = 1000): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

const SHORT_FUNCTION: Record<JobFunction, string> = {
  Engineering: "Eng",
  Product: "Product",
  Sales: "Sales",
  Marketing: "Mktg",
  Finance: "Finance",
  "Customer Success": "CS",
};

const CHIEF_TITLES: Record<JobFunction, string[]> = {
  Engineering: ["CTO", "Chief Technology Officer"],
  Product: ["CPO", "Chief Product Officer"],
  Sales: ["CRO", "Chief Revenue Officer", "Chief Sales Officer"],
  Marketing: ["CMO", "Chief Marketing Officer"],
  Finance: ["CFO", "Chief Financial Officer"],
  "Customer Success": ["CCO", "Chief Customer Officer"],
};

// The plain form comes first; the rest are the variants a real CRM collects for the same seat.
// Every title names exactly one function and level: "Head of" is written only for VPs.
export function titleVariants(jobFunction: JobFunction, level: Level): string[] {
  const f = jobFunction;
  switch (level) {
    case "Director":
      return [`Director of ${f}`, `${f} Director`, `Director, ${f}`];
    case "Senior Director":
      return [`Senior Director of ${f}`, `Sr. Director, ${f}`, `Senior ${f} Director`];
    case "VP":
      return [`VP ${f}`, `VP of ${f}`, `Vice President, ${f}`, `Head of ${f}`, `VP, ${SHORT_FUNCTION[f]}`];
    case "SVP":
      return [`SVP ${f}`, `SVP of ${f}`, `Senior Vice President, ${f}`];
    case "C-level":
      return CHIEF_TITLES[f];
  }
}

const normalise = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const BLOCKED = new Set(REAL_COMPANY_BLOCKLIST.map(normalise));

export function isBlockedCompanyName(name: string): boolean {
  return BLOCKED.has(normalise(name)) || name.split(/\s+/).some((word) => BLOCKED.has(normalise(word)));
}

function companyNames(seed: number): string[] {
  const names = COMPANY_WORDS.flatMap((word) => COMPANY_SUFFIXES.map((suffix) => `${word} ${suffix}`)).filter(
    (name) => !isBlockedCompanyName(name),
  );
  if (names.length < COMPANY_COUNT) throw new Error(`Only ${names.length} company names for ${COMPANY_COUNT} companies`);
  const random = randomFor(seed, "company-names");
  return names
    .map((name) => ({ name, order: random.next() }))
    .sort((x, y) => x.order - y.order)
    .slice(0, COMPANY_COUNT)
    .map(({ name }) => name);
}

const zip = <T>(values: readonly T[], weights: number[]): [T, number][] => values.map((value, i) => [value, weights[i] ?? 0]);

function shuffle<T>(random: Random, items: T[]): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = random.int(0, i);
    [items[i], items[j]] = [items[j], items[i]];
  }
}

type Random = {
  next: () => number;
  int: (min: number, max: number) => number;
  chance: (probability: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
  weighted: <T>(entries: readonly (readonly [T, number])[]) => T;
};

// Every random choice draws from its own stream, keyed by the seed, the person, company or search,
// and the purpose. Adding people, companies or new kinds of facts therefore never shifts the
// choices already made for anything else.
function randomFor(seed: number, ...key: (string | number)[]): Random {
  const hash = createHash("sha256").update(JSON.stringify([seed, ...key])).digest();
  let a = hash.readUInt32LE(0);
  let b = hash.readUInt32LE(4);
  let c = hash.readUInt32LE(8);
  let d = hash.readUInt32LE(12);
  // sfc32, the small fast generator from the PractRand test suite.
  const next = () => {
    a |= 0;
    b |= 0;
    c |= 0;
    d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(0, items.length - 1)];
    if (item === undefined) throw new Error("Cannot pick from an empty list");
    return item;
  };
  const weighted = <T>(entries: readonly (readonly [T, number])[]): T => {
    let roll = next() * entries.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [value, weight] of entries) {
      if (weight <= 0) continue;
      roll -= weight;
      if (roll < 0) return value;
    }
    const last = entries.findLast(([, weight]) => weight > 0);
    if (!last) throw new Error("Cannot pick from an empty list");
    return last[0];
  };
  return { next, int, chance: (probability) => next() < probability, pick, weighted };
}
