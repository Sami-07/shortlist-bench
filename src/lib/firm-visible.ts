import {
  FIRM_YEAR,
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
import {
  COMPANY_SUFFIXES,
  COMPANY_WORD_ENDS,
  COMPANY_WORD_STARTS,
  COMPANY_WORDS,
  FAMOUS_PEOPLE,
  FEMININE_FIRST_NAMES,
  FEMININE_SURNAMES,
  LAST_NAMES,
  MASCULINE_FIRST_NAMES,
  REAL_COMPANY_BLOCKLIST,
} from "./firm-lists";
import { randomFor } from "./random";

// The visible record: what a CRM holds about the firm, written from the hidden facts with
// deliberate mess.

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

// Shares of company records whose funding stage, ownership or revenue band the CRM is missing.
export const MISSING_STAGE_RATE = 0.2;
export const MISSING_OWNERSHIP_RATE = 0.1;
export const MISSING_REVENUE_RATE = 0.25;

export const TITLE_VARIANT_RATE = 0.5;
// A profile is stale when the person's newest seat is missing from it. A recent move is far more
// likely to be missing, so the chance is high for a seat started since STALE_RECENT_FROM.
export const STALE_RECENT_RATE = 0.34;
export const STALE_OLDER_RATE = 0.03;
export const STALE_RECENT_FROM = FIRM_YEAR - 2;
// Draws of a surname before giving up on finding a full name that is not a famous person's.
const MAX_NAME_DRAWS = 20;

export function visibleCompany(seed: number, company: CompanyFacts, name: string): VisibleCompany {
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

export function visiblePerson(
  seed: number,
  person: PersonFacts,
  companies: Map<number, VisibleCompany>,
  searches: Map<number, SearchFacts>,
): VisiblePerson {
  const companyName = (id: number) => {
    const company = companies.get(id);
    if (!company) throw new Error(`Person ${person.id} is linked to unknown company ${id}`);
    return company.name;
  };
  const shown = isStale(seed, person) ? person.seats.slice(0, -1) : person.seats;
  const workHistory = shown.map((seat, i): WorkRow => {
    const variants = titleVariants(seat.function, seat.level);
    const titles = randomFor(seed, "person", person.id, "title", i);
    const title = titles.chance(TITLE_VARIANT_RATE) ? titles.pick(variants.slice(1)) : variants[0];
    return { companyId: seat.companyId, title, startYear: seat.startYear, endYear: i === shown.length - 1 ? null : seat.endYear };
  });
  const current = workHistory.at(-1);
  if (!current) throw new Error(`Person ${person.id} has no seats`);
  const pastSearches = person.candidacies.map((candidacy): PastSearchEntry => {
    const search = searches.get(candidacy.searchId);
    if (!search) throw new Error(`Person ${person.id} has a candidacy in unknown search ${candidacy.searchId}`);
    return { searchId: search.id, year: search.year, text: pastSearchLine(seed, person.id, search, companyName(search.companyId), candidacy) };
  });
  return {
    id: person.id,
    name: personName(seed, person.id),
    headline: `${current.title} at ${companyName(current.companyId)}`,
    location: person.location,
    workHistory,
    pastSearches,
  };
}

const FIRST_NAMES = [...FEMININE_FIRST_NAMES, ...MASCULINE_FIRST_NAMES];
const FAMOUS = new Set(FAMOUS_PEOPLE);

function personName(seed: number, id: number): string {
  const first = randomFor(seed, "person", id, "first-name").pick(FIRST_NAMES);
  const surnames = randomFor(seed, "person", id, "last-name");
  for (let draw = 0; draw < MAX_NAME_DRAWS; draw++) {
    const surname = surnames.pick(LAST_NAMES);
    const name = `${first} ${FEMININE_FIRST_NAMES.includes(first) ? (FEMININE_SURNAMES[surname] ?? surname) : surname}`;
    if (!FAMOUS.has(name)) return name;
  }
  throw new Error(`No name for person ${id} that is not a famous person's`);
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

// A join such as "Ash" and "shaw" or "Elm" and "mead" doubles a sound and reads badly.
const joinsBadly = (start: string, end: string) => start.at(-1) === end[0] || (start.endsWith("sh") && end.startsWith("s"));

// One name per company, each with its own first word, so no two companies, and so none of one
// person's employers or clients, share a first word.
export function companyNames(seed: number, count: number): string[] {
  const joined = COMPANY_WORD_STARTS.flatMap((start) => COMPANY_WORD_ENDS.filter((end) => !joinsBadly(start, end)).map((end) => start + end));
  const words = [...new Set([...COMPANY_WORDS, ...joined])].filter((word) => !isBlockedCompanyName(word));
  if (words.length < count) throw new Error(`Only ${words.length} company names for ${count} companies`);
  const order = randomFor(seed, "company-names");
  return words
    .map((word) => ({ word, order: order.next() }))
    .sort((x, y) => x.order - y.order)
    .slice(0, count)
    .map(({ word }, i) => {
      const name = `${word} ${randomFor(seed, "company", i + 1, "suffix").pick(COMPANY_SUFFIXES)}`;
      if (isBlockedCompanyName(name)) throw new Error(`Company name ${name} is on the blocklist`);
      return name;
    });
}
