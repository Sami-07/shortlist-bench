import { sql, type Kysely } from "kysely";
import {
  answerKey,
  BRIEFS,
  companyMatches,
  matchesRule,
  nearMisses,
  seatInWhen,
  type Brief,
  type CandidacyCondition,
  type CompanyCondition,
  type NearMiss,
  type NearMissCondition,
  type Rule,
} from "./briefs";
import type { Database } from "./db";
import {
  CITIES,
  FIRM_YEAR,
  HEADCOUNT_BANDS,
  INDUSTRIES,
  LEVELS,
  PAY_BANDS_K,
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
  type PayBandK,
  type PersonFacts,
  type Reason,
  type RevenueBand,
  type SearchFacts,
  type SearchStage,
  type Stage,
} from "./facts";
import { companyNames, visibleCompany, visiblePerson, type VisibleCompany, type VisiblePerson, type WorkRow } from "./firm-visible";
import { factCode, planNotes, type PlannedNote } from "./note-plan";
import { randomFor, zip, type Random } from "./random";

// The generator works in three passes, all over the full firm whatever size is asked for, so that
// person N is the same at every size:
// 1. Past searches. Each one filled a real seat: its placed person is drawn from the full firm's
//    ids, and their career is fixed there and then.
// 2. People, in id order. Each career takes only seats that are still free, so nobody shares a
//    C-level seat and no company fills up with leaders. Some people are planted for a brief.
// 3. Slates. Each past search contacts more people than it places, and narrows at every stage.

// Companies and past searches are fixed universes, the same at every firm size.
export const COMPANY_COUNT = 3000;
export const SEARCH_COUNT = 300;
// The size of the full firm. A smaller firm is its first people.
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
// Where companies of an industry cluster: a hub city is HUB_WEIGHT times as likely as its base weight.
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
const HUB_WEIGHT = 3;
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
// How many of the firm's people can hold one level of one function at a company in the same year,
// by the company's head count. A company has one C-level seat per function, and small companies
// have no SVPs.
const SEATS_PER_LEVEL: Record<HeadcountBand, Record<Level, number>> = {
  "under 50": { Director: 2, "Senior Director": 1, VP: 1, SVP: 0, "C-level": 1 },
  "50 to 199": { Director: 3, "Senior Director": 2, VP: 1, SVP: 0, "C-level": 1 },
  "200 to 500": { Director: 4, "Senior Director": 3, VP: 1, SVP: 1, "C-level": 1 },
  "501 to 1,000": { Director: 6, "Senior Director": 4, VP: 2, SVP: 1, "C-level": 1 },
  "1,001 to 5,000": { Director: 10, "Senior Director": 6, VP: 2, SVP: 1, "C-level": 1 },
  "over 5,000": { Director: 15, "Senior Director": 10, VP: 3, SVP: 2, "C-level": 1 },
};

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
const PROMOTION_RATE = 0.75;
// Nobody holds one level for longer than this. Going back past it, the earlier seat was a level
// lower or, below the lowest level, the recorded career begins.
const MAX_YEARS_AT_LEVEL = 7;
// The chance a career that would begin at C-level keeps it; otherwise its first seat was SVP.
const FIRST_SEAT_C_LEVEL_RATE = 0.1;
// The chance a person's next seat stays in the industry of their last one.
const INDUSTRY_STICKINESS = 0.6;
// Random companies tried for a seat before searching the whole list for one with room.
const QUICK_COMPANY_DRAWS = 20;

// The chance a person lives where their company is headquartered; the rest work remotely.
const LIVES_AT_HQ_RATE = 0.8;
// Relocation preferences are recorded for few people, and some of them name a second city.
const RELOCATION_RATE = 0.03;
const SECOND_CITY_RATE = 0.3;
// Someone who started their seat in the last year is rarely looking.
const NEW_SEAT_AVAILABILITY: [Availability, number][] = [
  ["settled", 70],
  ["open", 24],
  ["actively looking", 6],
];
const AVAILABILITY_WEIGHTS: [Availability, number][] = [
  ["settled", 48],
  ["open", 37],
  ["actively looking", 15],
];
// Expected yearly pay in thousands of US dollars: the going rate for the level in San Francisco,
// scaled by the city the person lives in and the size of their company, then up to PAY_SPREAD
// above or below it for the person.
const SAN_FRANCISCO_PAY_K: Record<Level, number> = { Director: 230, "Senior Director": 285, VP: 400, SVP: 480, "C-level": 600 };
const CITY_PAY: Record<City, number> = {
  "San Francisco": 1,
  "New York": 1,
  Boston: 0.92,
  Austin: 0.86,
  Seattle: 0.95,
  Chicago: 0.86,
  Denver: 0.84,
  "Los Angeles": 0.92,
  Atlanta: 0.82,
  Toronto: 0.72,
  London: 0.78,
  Berlin: 0.62,
  Amsterdam: 0.66,
  Paris: 0.64,
  Dublin: 0.68,
  "Tel Aviv": 0.72,
  Singapore: 0.78,
};
const HEADCOUNT_PAY: Record<HeadcountBand, number> = {
  "under 50": 0.88,
  "50 to 199": 0.94,
  "200 to 500": 1,
  "501 to 1,000": 1.05,
  "1,001 to 5,000": 1.1,
  "over 5,000": 1.15,
};
const PAY_SPREAD = 0.1;
// The seat wanted next: the same level, one up or two up, in the same function.
const NEXT_STEP_WEIGHTS: [number, number][] = [
  [0, 48],
  [1, 45],
  [2, 7],
];

// Past searches are mostly for leaders: a director seat is less likely to come from a search.
const SEARCH_LEVEL_ACCEPT: Record<Level, number> = { Director: 0.02, "Senior Director": 0.05, VP: 1, SVP: 0.8, "C-level": 1 };
// Draws of a person for a past search before giving up.
const MAX_PLACEMENT_DRAWS = 10_000;
// A past search's slate narrows at every stage. Its finalists, the placed person included, number
// FINALISTS_PER_SEARCH; each earlier stage was reached by a few more people, and the whole slate is
// at least CONTACTED_PER_SEARCH people.
const FINALISTS_PER_SEARCH: [number, number][] = [
  [2, 20],
  [3, 45],
  [4, 35],
];
const MORE_REACHED: Record<"shortlisted" | "interviewed" | "screened", [number, number]> = {
  shortlisted: [1, 2],
  interviewed: [1, 2],
  screened: [1, 4],
};
const CONTACTED_PER_SEARCH: [number, number] = [8, 16];
// How much likelier a slate is to take someone already in another past search: the firm goes back
// to people it knows.
const KNOWN_CANDIDATE_WEIGHT = 4;
// How far a planted candidacy goes, among the stages its brief allows.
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
  contacted: [8, 8, 50, 0, 34],
  screened: [15, 10, 30, 10, 35],
  interviewed: [15, 8, 12, 45, 20],
  shortlisted: [15, 6, 9, 55, 15],
  finalist: [15, 6, 9, 55, 15],
};

// Share of people given planted facts for one brief: a true match or a near-miss that fails
// exactly one condition. Planting only shapes the data: who is in an answer key is still decided
// by running the rule over the finished hidden facts.
export const PLANT_RATE = 0.1;
export const PLANT_MATCH_RATE = 0.4;
// A planted person is drawn like anyone else, again and again, until one fits the plant; after
// this many tries the person stays as they naturally were.
const PLANT_ATTEMPTS = 2000;

// Which brief a planted person was built for, and the one condition a near-miss was built to
// fail (null for a planted match). Kept for measuring the firm, never written to the database.
export type Plant = { personId: number; briefId: string; broken: NearMissCondition | null };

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
  // Each placed person's past search and the career fixed when it was drawn.
  placements: Map<number, { searchId: number; career: Career }>;
  // For each past search, how many people its slate holds at each stage, and how many it has so far.
  slates: Map<number, Record<SearchStage, number>>;
  filled: Map<number, Record<SearchStage, number>>;
  // How many of the firm's people hold a company's function and level, by year from EARLIEST_SEAT_YEAR.
  occupied: Map<string, number[]>;
  briefs: Brief[];
  nearMisses: Map<string, NearMiss[]>;
  pools: Map<string, CompanyFacts[]>;
};

export function generateFirm({ seed, size, briefs }: { seed: number; size: number; briefs: Brief[] }): Firm {
  if (size > FULL_SIZE) throw new Error(`The firm holds at most ${FULL_SIZE} people`);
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
    slates: new Map(),
    filled: new Map(),
    occupied: new Map(),
    briefs,
    nearMisses: new Map(briefs.map((brief) => [brief.id, nearMisses(brief.rule)])),
    pools: new Map(),
  };
  for (const brief of briefs) {
    if (brief.rule.seat?.company && companyPool(context, brief.rule.seat.company).length === 0) {
      throw new Error(`Brief ${brief.id} matches no company, so nobody can be planted for it`);
    }
  }
  generateSearches(context);

  const careers: Career[] = [];
  const people: PersonFacts[] = [];
  const plants: Plant[] = [];
  for (let id = 1; id <= FULL_SIZE; id++) {
    const { career, person, plant } = generatePerson(context, id);
    if (!context.placements.has(id)) occupy(context, career);
    careers.push(career);
    people.push(person);
    if (plant) plants.push(plant);
  }
  fillSlates(context, people, careers, new Map(plants.map((plant) => [plant.personId, plant])));
  for (const person of people) person.candidacies.sort((a, b) => a.searchId - b.searchId);

  const kept = people.slice(0, size);
  const names = companyNames(seed, COMPANY_COUNT);
  const visibleCompanies = companies.map((company, i) => {
    const name = names[i];
    if (name === undefined) throw new Error(`Company ${company.id} has no name`);
    return visibleCompany(seed, company, name);
  });
  const visibleById = new Map(visibleCompanies.map((company) => [company.id, company]));
  const visiblePeople = kept.map((person) => visiblePerson(seed, person, visibleById, context.searchById));
  const notePlans = kept.map((person, i) => planNotes(seed, person, visiblePeople[i], companies, visibleCompanies, context.searchById));
  return {
    seed,
    companies,
    searches: context.searches,
    people: kept,
    notePlans,
    visible: { companies: visibleCompanies, people: visiblePeople },
    plants: plants.filter((plant) => plant.personId <= size),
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
    CITIES.map((city): [City, number] => [city, CITY_WEIGHTS[city] * (city === hub ? HUB_WEIGHT : 1)]),
  );
  const [from, to] = FOUNDED[kind];
  const foundedYear = randomFor(seed, "company", id, "founded").int(young ? Math.max(from, YOUNG_FOUNDED_FROM) : from, Math.max(to, YOUNG_FOUNDED_FROM));
  return { company: { id, industry, stage, ownership, revenue, headcount, hq }, foundedYear };
}

// Each past search filled one real seat: its placed person is drawn from the full firm's ids, and
// the search is one of that person's seats, so a placement always agrees with the person's seats.
// Directors are rarely placed through a search.
function generateSearches(context: Context): void {
  const taken = new Set<number>();
  for (let id = 1; id <= SEARCH_COUNT; id++) {
    const random = randomFor(context.seed, "search", id);
    let search: SearchFacts | undefined;
    for (let draw = 0; !search; draw++) {
      if (draw === MAX_PLACEMENT_DRAWS) throw new Error(`Past search ${id} found nobody to place in ${MAX_PLACEMENT_DRAWS} draws`);
      const personId = random.int(1, FULL_SIZE);
      if (taken.has(personId)) continue;
      const career = naturalCareer(context, personId);
      const seats = career.seats.filter((seat) => seat.startYear >= FIRST_SEARCH_YEAR);
      if (seats.length === 0) continue;
      const seat = random.pick(seats);
      const level = LEVELS[seat.level];
      if (!random.chance(SEARCH_LEVEL_ACCEPT[level])) continue;
      taken.add(personId);
      occupy(context, career);
      context.placements.set(personId, { searchId: id, career });
      search = { id, function: career.function, level, companyId: seat.companyId, year: seat.startYear };
    }
    context.searches.push(search);
    context.searchById.set(id, search);

    const slate = randomFor(context.seed, "search", id, "slate-size");
    const finalists = slate.weighted(FINALISTS_PER_SEARCH);
    const shortlisted = finalists + slate.int(...MORE_REACHED.shortlisted);
    const interviewed = shortlisted + slate.int(...MORE_REACHED.interviewed);
    const screened = interviewed + slate.int(...MORE_REACHED.screened);
    const contacted = Math.max(screened + 1, slate.int(...CONTACTED_PER_SEARCH));
    context.slates.set(id, {
      placed: 1,
      finalist: finalists - 1,
      shortlisted: shortlisted - finalists,
      interviewed: interviewed - shortlisted,
      screened: screened - interviewed,
      contacted: contacted - screened,
    });
    context.filled.set(id, { placed: 1, finalist: 0, shortlisted: 0, interviewed: 0, screened: 0, contacted: 0 });
  }
}

// The levels and years of a career, built from today backwards. Going back, each seat was at the
// same level or one lower, and nobody stays at one level longer than MAX_YEARS_AT_LEVEL.
function drawSeats(random: Random): DraftSeat[] {
  let level = random.weighted(CURRENT_LEVEL_WEIGHTS);
  const seatCount = random.weighted(SEAT_COUNT_WEIGHTS);
  let startYear = FIRM_YEAR - random.weighted(CURRENT_TENURE_WEIGHTS);
  // The last year the person held the level of the seat being added.
  let levelEnd = FIRM_YEAR;
  const seats: DraftSeat[] = [{ level, companyId: 0, startYear, endYear: null }];
  while (seats.length < seatCount) {
    const endYear = startYear;
    startYear = endYear - random.weighted(PAST_TENURE_WEIGHTS);
    if (startYear < EARLIEST_SEAT_YEAR) break;
    if (levelEnd - startYear > MAX_YEARS_AT_LEVEL || (level > 0 && random.chance(PROMOTION_RATE))) {
      if (level === 0) break;
      level -= 1;
      levelEnd = endYear;
    }
    seats.unshift({ level, companyId: 0, startYear, endYear });
  }
  const first = seats[0];
  if (seats.length > 1 && first.level === LEVELS.length - 1 && !random.chance(FIRST_SEAT_C_LEVEL_RATE)) first.level -= 1;
  return seats;
}

// A person's career before any planting: one function, and seats at companies with room for them.
function naturalCareer(context: Context, id: number): Career {
  const random = randomFor(context.seed, "person", id, "career");
  const career = { function: random.weighted(FUNCTION_WEIGHTS), seats: drawSeats(random) };
  if (!assignCompanies(context, career, random, null)) throw new Error(`No company has room for person ${id}'s career`);
  return career;
}

// Gives each seat a company that existed when the seat began, has room for it, and differs from
// the seats either side. A move mostly stays in the industry of the seat before it. With `pinned`,
// that seat's company comes from its pool first, and the seats before it are filled going back,
// each mostly in the industry of the seat after it. False if some seat finds no company.
function assignCompanies(context: Context, career: Career, random: Random, pinned: { index: number; pool: CompanyFacts[] } | null): boolean {
  const { seats } = career;
  const indexes = seats.map((_, i) => i);
  const order = pinned
    ? [pinned.index, ...indexes.filter((i) => i > pinned.index), ...indexes.filter((i) => i < pinned.index).reverse()]
    : indexes;
  for (const i of order) {
    const seat = seats[i];
    const neighbours = [seats[i - 1]?.companyId, seats[i + 1]?.companyId].filter((id): id is number => id !== undefined && id !== 0);
    let company: CompanyFacts | undefined;
    if (pinned && i === pinned.index) {
      const fitting = pinned.pool.filter(
        (candidate) => (context.founded.get(candidate.id) ?? FIRM_YEAR) <= seat.startYear && hasRoom(context, career.function, seat, candidate),
      );
      company = fitting.length > 0 ? random.pick(fitting) : undefined;
    } else {
      const anchorId = pinned && i < pinned.index ? seats[i + 1]?.companyId : seats[i - 1]?.companyId;
      const anchor = anchorId === undefined ? undefined : context.companyById.get(anchorId);
      const sameIndustry = anchor && random.chance(INDUSTRY_STICKINESS) ? context.byIndustry.get(anchor.industry) : undefined;
      company =
        (sameIndustry && pickOpen(context, sameIndustry, career.function, seat, neighbours, random)) ??
        pickOpen(context, context.byFounding, career.function, seat, neighbours, random);
    }
    if (!company) return false;
    seat.companyId = company.id;
  }
  return true;
}

// A company of the list that existed when the seat began, has room for it and is not one to avoid.
function pickOpen(context: Context, list: ByFounding, jobFunction: JobFunction, seat: DraftSeat, avoid: number[], random: Random) {
  const open = openCount(list, seat.startYear);
  const fits = (company: CompanyFacts) => !avoid.includes(company.id) && hasRoom(context, jobFunction, seat, company);
  if (open === 0) return undefined;
  for (let draw = 0; draw < QUICK_COMPANY_DRAWS; draw++) {
    const company = list.companies[random.int(0, open - 1)];
    if (fits(company)) return company;
  }
  const fitting = list.companies.slice(0, open).filter(fits);
  return fitting.length > 0 ? random.pick(fitting) : undefined;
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

// A seat holds the years from its start up to, not including, its end: the year of a move belongs
// to the new seat.
function heldYears(seat: DraftSeat): number[] {
  return Array.from({ length: (seat.endYear ?? FIRM_YEAR + 1) - seat.startYear }, (_, i) => seat.startYear + i);
}

const occupancyKey = (companyId: number, jobFunction: JobFunction, level: number) => `${companyId} ${jobFunction} ${level}`;

function hasRoom(context: Context, jobFunction: JobFunction, seat: DraftSeat, company: CompanyFacts): boolean {
  const room = SEATS_PER_LEVEL[company.headcount][LEVELS[seat.level]];
  const held = context.occupied.get(occupancyKey(company.id, jobFunction, seat.level));
  return heldYears(seat).every((year) => (held?.[year - EARLIEST_SEAT_YEAR] ?? 0) < room);
}

function occupy(context: Context, career: Career): void {
  for (const seat of career.seats) {
    const key = occupancyKey(seat.companyId, career.function, seat.level);
    const held = context.occupied.get(key) ?? Array<number>(FIRM_YEAR - EARLIEST_SEAT_YEAR + 1).fill(0);
    for (const year of heldYears(seat)) held[year - EARLIEST_SEAT_YEAR] += 1;
    context.occupied.set(key, held);
  }
}

function generatePerson(context: Context, id: number): { career: Career; person: PersonFacts; plant: Plant | null } {
  const { seed } = context;
  const named = (purpose: string) => randomFor(seed, "person", id, purpose);
  const placement = context.placements.get(id);
  if (placement) {
    const person = drawFacts(context, id, placement.career, named);
    person.candidacies.push({ searchId: placement.searchId, stage: "placed", reason: null });
    return { career: placement.career, person, plant: null };
  }
  const career = naturalCareer(context, id);
  const unplanted = { career, person: drawFacts(context, id, career, named), plant: null };

  // Planting. A placed person is never planted, so their seats keep agreeing with their placement.
  const random = randomFor(seed, "person", id, "plant");
  if (context.briefs.length === 0 || !random.chance(PLANT_RATE)) return unplanted;
  const brief = random.pick(context.briefs);
  // A near-miss breaks one condition, chosen evenly among the brief's conditions, then one of that
  // condition's neighbouring values. Being placed cannot be planted: placements come only from
  // past searches.
  const neighbours = (context.nearMisses.get(brief.id) ?? []).filter((neighbour) => neighbour.condition !== "placed");
  const conditions = [...new Set(neighbours.map((neighbour) => neighbour.condition))];
  const condition = random.chance(PLANT_MATCH_RATE) ? null : random.pick(conditions);
  const neighbour = condition === null ? null : random.pick(neighbours.filter((candidate) => candidate.condition === condition));
  const planted = plantPerson(context, id, career, brief.rule, neighbour, random);
  return planted ? { ...planted, plant: { personId: id, briefId: brief.id, broken: condition } } : unplanted;
}

// Draws the person again and again, exactly as anyone else is drawn, until they satisfy the
// target: the brief's rule for a match, or one near-miss neighbour of it. Only the city a
// relocation plant names is set rather than drawn. The plant is kept only if it came out as
// intended: a match matches, and a near-miss fails the brief while matching the neighbour, so it
// fails for exactly the one reason.
function plantPerson(
  context: Context,
  id: number,
  natural: Career,
  brief: Rule,
  neighbour: NearMiss | null,
  random: Random,
): { career: Career; person: PersonFacts } | null {
  const target = neighbour?.rule ?? brief;
  const nearMiss = neighbour && { brief, condition: neighbour.condition };
  const index = { companies: context.companyById, searches: context.searchById };
  for (let attempt = 0; attempt < PLANT_ATTEMPTS; attempt++) {
    const career = target.seat || target.candidacy ? plantedCareer(context, natural, target, nearMiss, random) : natural;
    if (!career) continue;
    const candidacies = target.candidacy ? plantedCandidacies(context, career, target.candidacy, nearMiss, random) : [];
    if (!candidacies) continue;
    const person = drawFacts(context, id, career, () => random);
    person.candidacies = candidacies;
    if (target.relocatesTo) {
      if (person.location === target.relocatesTo) continue;
      person.relocatesTo = relocationList(random, target.relocatesTo, person.location);
    }
    const intended = neighbour ? !matchesRule(brief, person, index) && matchesRule(neighbour.rule, person, index) : matchesRule(brief, person, index);
    if (!intended) continue;
    for (const candidacy of candidacies) {
      const filled = context.filled.get(candidacy.searchId);
      if (!filled) throw new Error(`Unknown past search ${candidacy.searchId}`);
      filled[candidacy.stage] += 1;
    }
    return { career, person };
  }
  return null;
}

// A career drawn like anyone's in the target's function, kept only if one of its seats can be the
// seat the target asks for. A near-miss in the wrong years takes a seat outside the brief's window.
function plantedCareer(
  context: Context,
  natural: Career,
  target: Rule,
  nearMiss: { brief: Rule; condition: NearMissCondition } | null,
  random: Random,
): Career | null {
  const career: Career = {
    function: target.seat?.function ?? target.candidacy?.search.function ?? natural.function,
    seats: drawSeats(random),
  };
  const { seat } = target;
  if (!seat) return assignCompanies(context, career, random, null) ? career : null;
  const avoid = nearMiss?.condition === "years" || nearMiss?.condition === "current" ? nearMiss.brief.seat?.when : undefined;
  const options = career.seats.flatMap((held, i) =>
    seatInWhen(seat.when, held) && (!seat.levels || seat.levels.includes(LEVELS[held.level])) && !(avoid && seatInWhen(avoid, held)) ? [i] : [],
  );
  if (options.length === 0) return null;
  const index = random.pick(options);
  const pinned = seat.company ? { index, pool: companyPool(context, seat.company) } : null;
  return assignCompanies(context, career, random, pinned) ? career : null;
}

// Candidacies in past searches the target asks for, each at a stage the career fits and the
// search's slate still has room for. A near-miss one stage short stops exactly at that stage.
function plantedCandidacies(
  context: Context,
  career: Career,
  condition: CandidacyCondition,
  nearMiss: { condition: NearMissCondition } | null,
  random: Random,
): Candidacy[] | null {
  const reached = SEARCH_STAGES.indexOf(condition.reached);
  const stagesFor = (search: SearchFacts) =>
    STAGE_WEIGHTS.filter(([stage]) => {
      const i = SEARCH_STAGES.indexOf(stage);
      return (nearMiss?.condition === "stage reached" ? i === reached : i >= reached) && fits(career, search, stage) && hasSlot(context, search.id, stage);
    });
  const options = context.searches.filter(
    (search) =>
      (condition.search.function === undefined || search.function === condition.search.function) &&
      (condition.search.level === undefined || search.level === condition.search.level) &&
      stagesFor(search).length > 0,
  );
  const chosen: SearchFacts[] = [];
  while (chosen.length < (condition.searches ?? 1)) {
    const remaining = options.filter((search) => !chosen.includes(search));
    if (remaining.length === 0) return null;
    chosen.push(random.pick(remaining));
  }
  return chosen.map((search) => {
    const stage = random.weighted(stagesFor(search));
    return { searchId: search.id, stage, reason: condition.reason ?? reasonFor(random, stage) };
  });
}

function hasSlot(context: Context, searchId: number, stage: SearchStage): boolean {
  return (context.filled.get(searchId)?.[stage] ?? Infinity) < (context.slates.get(searchId)?.[stage] ?? 0);
}

// Where the person lives and would move, how open they are to a move, the pay they expect and the
// seat they want next, each drawn from the stream `random` gives for its purpose.
function drawFacts(context: Context, id: number, career: Career, random: (purpose: string) => Random): PersonFacts {
  const current = career.seats.at(-1);
  if (!current) throw new Error(`Person ${id} has no seats`);
  const company = context.companyById.get(current.companyId);
  if (!company) throw new Error(`Person ${id} works at unknown company ${current.companyId}`);
  const level = LEVELS[current.level];
  const location = random("location").chance(LIVES_AT_HQ_RATE)
    ? company.hq
    : random("remote-city").weighted(CITIES.map((city) => [city, CITY_WEIGHTS[city]]));
  const relocation = random("relocation");
  const relocatesTo = relocation.chance(RELOCATION_RATE)
    ? relocationList(relocation, relocation.pick(CITIES.filter((city) => city !== location)), location)
    : [];
  const availability = random("availability").weighted(FIRM_YEAR - current.startYear <= 1 ? NEW_SEAT_AVAILABILITY : AVAILABILITY_WEIGHTS);
  const pay = SAN_FRANCISCO_PAY_K[level] * CITY_PAY[location] * HEADCOUNT_PAY[company.headcount] * (1 + PAY_SPREAD * (2 * random("pay").next() - 1));
  const payFromK: PayBandK = PAY_BANDS_K.findLast((edge) => edge <= pay) ?? PAY_BANDS_K[0];
  const step = random("next-seat").weighted(NEXT_STEP_WEIGHTS);
  return {
    id,
    seats: career.seats.map((seat) => ({
      function: career.function,
      level: LEVELS[seat.level],
      companyId: seat.companyId,
      startYear: seat.startYear,
      endYear: seat.endYear,
    })),
    location,
    relocatesTo,
    availability,
    payFromK,
    wantsNext: { function: career.function, level: LEVELS[Math.min(LEVELS.length - 1, current.level + step)] },
    candidacies: [],
  };
}

function relocationList(random: Random, first: City, location: City): City[] {
  return random.chance(SECOND_CITY_RATE) ? [first, random.pick(CITIES.filter((city) => city !== first && city !== location))] : [first];
}

// Fills each past search's slate, oldest search first and from the finalists down, with people who
// fit the search at that stage, preferring people the firm already knows from another search. A
// planted person joins a slate only if they still fail or match their brief as planted.
function fillSlates(context: Context, people: PersonFacts[], careers: Career[], plants: Map<number, Plant>): void {
  const index = { companies: context.companyById, searches: context.searchById };
  const briefs = new Map(context.briefs.map((brief) => [brief.id, brief]));
  const plantHolds = (plant: Plant, person: PersonFacts) => {
    const brief = briefs.get(plant.briefId);
    if (!brief) throw new Error(`Unknown brief ${plant.briefId}`);
    if (plant.broken === null) return matchesRule(brief.rule, person, index);
    const neighbours = (context.nearMisses.get(brief.id) ?? []).filter((neighbour) => neighbour.condition === plant.broken);
    return !matchesRule(brief.rule, person, index) && neighbours.some((neighbour) => matchesRule(neighbour.rule, person, index));
  };
  const careerOf = (person: PersonFacts) => {
    const career = careers[person.id - 1];
    if (!career) throw new Error(`Person ${person.id} has no career`);
    return career;
  };

  for (const search of context.searches.toSorted((a, b) => a.year - b.year || a.id - b.id)) {
    const random = randomFor(context.seed, "search", search.id, "slate");
    const slate = context.slates.get(search.id);
    const filled = context.filled.get(search.id);
    if (!slate || !filled) throw new Error(`Past search ${search.id} has no slate`);
    const candidates = people
      .filter((person) => !person.candidacies.some((candidacy) => candidacy.searchId === search.id) && fits(careerOf(person), search, "contacted"))
      .map((person) => ({ person, order: random.next() ** (1 / (person.candidacies.length > 0 ? KNOWN_CANDIDATE_WEIGHT : 1)) }))
      .sort((a, b) => b.order - a.order)
      .map(({ person }) => person);
    for (const stage of SEARCH_STAGES.filter((stage) => stage !== "placed").toReversed()) {
      for (let i = 0; i < candidates.length && filled[stage] < slate[stage]; i++) {
        const person = candidates[i];
        if (!fits(careerOf(person), search, stage)) continue;
        const candidacy = { searchId: search.id, stage, reason: reasonFor(random, stage) };
        const plant = plants.get(person.id);
        if (plant && !plantHolds(plant, { ...person, candidacies: [...person.candidacies, candidacy] })) continue;
        person.candidacies.push(candidacy);
        filled[stage] += 1;
        candidates.splice(i, 1);
        i -= 1;
      }
    }
  }
}

// The seat held in a year: the latest one started by then. A seat that ends in a year shares it
// with the next, which counts as the one held.
function seatIndexAt(career: Career, year: number): number {
  return career.seats.findLastIndex((seat) => seat.startYear <= year);
}

// Whether a past search could have taken this person to the stage: same function, at the search's
// level or up to two below at the time to be contacted or screened, and at most one below to go
// further; not working at the client (a client's staff are off limits), and not someone who joined
// the client that year, which would read as a placement.
function fits(career: Career, search: SearchFacts, stage: SearchStage): boolean {
  if (career.function !== search.function) return false;
  const held = career.seats[seatIndexAt(career, search.year)];
  if (!held) return false;
  const level = LEVELS.indexOf(search.level);
  const lowest = SEARCH_STAGES.indexOf(stage) >= SEARCH_STAGES.indexOf("interviewed") ? level - 1 : level - 2;
  if (held.level > level || held.level < lowest) return false;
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

// Replaces the firm in the database: hidden facts, note plan, visible record and answer keys
// together. It deletes only what the generator itself writes, never stored runs, the spend ledger
// or notes, which are paid for. It refuses a firm that would make the stored notes wrong.
export async function writeFirm(db: Kysely<Database>, firm: Firm, briefs: Brief[]): Promise<void> {
  const companies = new Map(firm.visible.companies.map((company) => [company.id, company]));
  await db.transaction().execute(async (trx) => {
    await checkNotesStillHold(trx, firm);
    for (const table of [
      "hidden.answer_key",
      "hidden.note_plan",
      "hidden.candidacy",
      "hidden.seat",
      "hidden.person",
      "hidden.search",
      "hidden.company",
      "hidden.firm",
    ]) {
      await sql`delete from ${sql.table(table)}`.execute(trx);
    }
    await sql`delete from visible.chunk where kind <> 'note'`.execute(trx);
    await sql`delete from visible.work_history`.execute(trx);
    await sql`delete from visible.person where id not in (select person_id from visible.chunk where kind = 'note')`.execute(trx);
    await sql`delete from visible.company`.execute(trx);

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
    // People with notes were kept, so their rows are updated in place.
    for (const rows of batches(visiblePeople)) {
      await trx
        .insertInto("visible.person")
        .values(rows)
        .onConflict((conflict) =>
          conflict.column("id").doUpdateSet((update) => ({
            name: update.ref("excluded.name"),
            headline: update.ref("excluded.headline"),
            location: update.ref("excluded.location"),
          })),
        )
        .execute();
    }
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

// The firm the database holds, made again from the seed and size it was generated with.
export async function readStoredFirm(db: Kysely<Database>): Promise<Firm> {
  const stored = await db.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirst();
  if (!stored) throw new Error("The database holds no firm; run pnpm generate first");
  return generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS });
}

// Notes are written from the stored firm's note plan, so a firm with another seed, fewer people or
// a different plan for anyone with notes would leave notes that no longer match the hidden facts.
async function checkNotesStillHold(trx: Kysely<Database>, firm: Firm): Promise<void> {
  const noted = await trx.selectFrom("visible.chunk").select("person_id").distinct().where("kind", "=", "note").execute();
  if (noted.length === 0) return;
  const problem = await notePlanProblem(trx, firm, noted.map((row) => row.person_id));
  if (problem) {
    throw new Error(
      `The database holds paid notes for ${noted.length} people, and this firm would make them wrong: ${problem}. ` +
        "Delete their note chunks first if that is really wanted; the raw responses stay on disk.",
    );
  }
}

// Why these people's note plans in the database differ from the firm's, or null when they agree.
export async function notePlanProblem(db: Kysely<Database>, firm: Firm, ids: number[]): Promise<string | null> {
  if (ids.length === 0) return null;
  const stored = await db.selectFrom("hidden.firm").select("seed").executeTakeFirst();
  if (stored?.seed !== firm.seed) return `the database holds seed ${stored?.seed ?? "none"}, not seed ${firm.seed}`;
  const beyond = ids.filter((id) => id > firm.people.length);
  if (beyond.length > 0) return `${beyond.length} of them are beyond this firm's ${firm.people.length} people`;
  const storedPlans = new Map<number, string[]>();
  for (const batch of batches(ids)) {
    const rows = await db
      .selectFrom("hidden.note_plan")
      .select(["person_id", "seq", sql<string>`to_char(written_on, 'YYYY-MM-DD')`.as("written_on"), "kind", "recruiter", "facts"])
      .where("person_id", "in", batch)
      .orderBy("person_id")
      .orderBy("seq")
      .execute();
    for (const row of rows) {
      const key = JSON.stringify([row.seq, row.written_on, row.kind, row.recruiter, row.facts]);
      storedPlans.set(row.person_id, [...(storedPlans.get(row.person_id) ?? []), key]);
    }
  }
  const changed = ids.filter((id) => {
    const plan = (firm.notePlans[id - 1] ?? []).map((note) =>
      JSON.stringify([note.seq, note.writtenOn, note.kind, note.recruiter, note.facts.map(factCode)]),
    );
    return JSON.stringify(plan) !== JSON.stringify(storedPlans.get(id) ?? []);
  });
  if (changed.length > 0) return `the note plan of ${changed.length} of them differs, for example person ${changed[0]}`;
  return null;
}

// The profile chunk: a context line, the headline, the location, then the whole visible work
// history, newest first, with what the CRM's company record shows next to each job.
function profileChunk(person: VisiblePerson, companies: Map<number, VisibleCompany>): string {
  const jobs = person.workHistory.toReversed().map((row) => {
    const company = companies.get(row.companyId);
    if (!company) throw new Error(`Person ${person.id} worked at unknown company ${row.companyId}`);
    return profileJobLine(row, company);
  });
  const currentTitle = person.workHistory.at(-1)?.title ?? "";
  return [`${person.name} · ${currentTitle} · profile · ${FIRM_YEAR}`, person.headline, `Location: ${person.location}`, "Work history:", ...jobs].join(
    "\n",
  );
}

// One job of a profile's work history, with what the CRM's company record shows next to it. The
// Misses page quotes it as the profile holds it.
export function profileJobLine(row: WorkRow, company: VisibleCompany): string {
  const details = [
    company.industry,
    company.stage,
    company.ownership,
    company.revenue && `${company.revenue} revenue`,
    `${company.headcount} people`,
    `HQ ${company.hq}`,
  ].filter(Boolean);
  return `${row.title}, ${company.name} (${details.join(", ")}), ${row.startYear} to ${row.endYear ?? "present"}`;
}

function* batches<T>(rows: T[], size = 1000): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}
