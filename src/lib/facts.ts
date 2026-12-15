// The vocabulary of hidden facts: what is true about every company, past search and person in the
// fictional firm. The generator creates these first; the visible record is written from them.

// The firm's "today". Fixed so the same seed always gives the same firm, whenever it runs.
export const FIRM_YEAR = 2026;

export const FUNCTIONS = ["Engineering", "Product", "Sales", "Marketing", "Finance", "Customer Success"] as const;
// In career order. "Head of" is a title variant, not a level.
export const LEVELS = ["Director", "Senior Director", "VP", "SVP", "C-level"] as const;
export const INDUSTRIES = [
  "fintech",
  "healthtech",
  "devtools",
  "cybersecurity",
  "AI infrastructure",
  "e-commerce",
  "HR tech",
  "logistics",
  "edtech",
  "martech",
  "proptech",
  "insurtech",
] as const;
// A funding stage belongs to venture-backed companies (Seed to Series D+) and public ones (Public).
// Private-equity-backed and bootstrapped companies have none.
export const STAGES = ["Seed", "Series A", "Series B", "Series C", "Series D+", "Public"] as const;
export const OWNERSHIPS = ["venture-backed", "private-equity-backed", "public", "bootstrapped"] as const;
// Bands are half-open, so no value sits on two: "$50-100M" is from $50M up to but not including
// $100M, and "over $500M" starts at $500M.
export const REVENUE_BANDS = ["under $10M", "$10-50M", "$50-100M", "$100-500M", "over $500M"] as const;
// Head counts are whole people, so these bands are closed: "200 to 500" includes both ends.
export const HEADCOUNT_BANDS = ["under 50", "50 to 199", "200 to 500", "501 to 1,000", "1,001 to 5,000", "over 5,000"] as const;
export const CITIES = [
  "San Francisco",
  "New York",
  "Boston",
  "Austin",
  "Seattle",
  "Chicago",
  "Denver",
  "Los Angeles",
  "Atlanta",
  "Toronto",
  "London",
  "Berlin",
  "Amsterdam",
  "Paris",
  "Dublin",
  "Tel Aviv",
  "Singapore",
] as const;
export const AVAILABILITIES = ["settled", "open", "actively looking"] as const;
// Expected yearly pay, as the lower edge of a band in thousands of US dollars. Each band runs up to
// the next edge, so "$250-300k" is 250 and is below $300k; the last band, "$650k+", has no top.
export const PAY_BANDS_K = [150, 200, 250, 300, 350, 400, 500, 650] as const;
// How far a person got in a past search, in order. Reaching a stage means reaching it or going further.
export const SEARCH_STAGES = ["contacted", "screened", "interviewed", "shortlisted", "finalist", "placed"] as const;
// Why someone who was not placed did not go further.
export const REASONS = ["compensation", "location", "timing", "client chose someone else", "candidate withdrew"] as const;

export type JobFunction = (typeof FUNCTIONS)[number];
export type Level = (typeof LEVELS)[number];
export type Industry = (typeof INDUSTRIES)[number];
export type Stage = (typeof STAGES)[number];
export type Ownership = (typeof OWNERSHIPS)[number];
export type RevenueBand = (typeof REVENUE_BANDS)[number];
export type HeadcountBand = (typeof HEADCOUNT_BANDS)[number];
export type City = (typeof CITIES)[number];
export type Availability = (typeof AVAILABILITIES)[number];
export type PayBandK = (typeof PAY_BANDS_K)[number];
export type SearchStage = (typeof SEARCH_STAGES)[number];
export type Reason = (typeof REASONS)[number];

export type CompanyFacts = {
  id: number;
  industry: Industry;
  stage: Stage | null;
  ownership: Ownership;
  revenue: RevenueBand;
  headcount: HeadcountBand;
  hq: City;
};

// One role the firm filled for a client: the seat, the client company and the year it ran.
export type SearchFacts = { id: number; function: JobFunction; level: Level; companyId: number; year: number };

// A seat ending in a year shares that year with the next seat, which starts in it. The current
// seat has no end year.
export type Seat = { function: JobFunction; level: Level; companyId: number; startYear: number; endYear: number | null };

// A placed candidacy has no reason; every other one has the reason it went no further.
export type Candidacy = { searchId: number; stage: SearchStage; reason: Reason | null };

export type PersonFacts = {
  id: number;
  seats: Seat[];
  location: City;
  relocatesTo: City[];
  availability: Availability;
  payFromK: PayBandK;
  wantsNext: { function: JobFunction; level: Level };
  candidacies: Candidacy[];
};

export type HiddenFacts = { companies: CompanyFacts[]; searches: SearchFacts[]; people: PersonFacts[] };

// The top of a pay band, or null for the open-ended top band.
export function payBandTopK(fromK: PayBandK): number | null {
  return PAY_BANDS_K[PAY_BANDS_K.indexOf(fromK) + 1] ?? null;
}
