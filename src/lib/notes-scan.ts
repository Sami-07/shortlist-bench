import { CITIES, INDUSTRIES, SEARCH_STAGES, type JobFunction, type Level, type Reason, type SearchStage } from "./facts";
import { titleVariants } from "./firm-visible";
import { CITY_ALIASES, type FactDetail, type NoteInput } from "./notes";

// A fact of a tested kind that a note states without its plan giving it ("added"), or a planned
// fact the note does not state exactly ("missing").
export type ScanFinding = { problem: "added" | "missing"; kind: string; detail: string };

const LEVEL_PATTERNS: [Level, RegExp][] = [
  ["C-level", /\b(c[etpromf]o|cco|chief [a-z]+(?: [a-z]+)? officer|c-suite|c-level)s?\b/gi],
  ["SVP", /\b(svp|senior vice president)s?\b/gi],
  ["VP", /\b(vp|vice president|head of)s?\b/gi],
  ["Senior Director", /\b(senior|sr\.?) (?:[a-z]+ )?director\b/gi],
  ["Director", /\bdirector\b/gi],
];

const FUNCTION_WORDS: Record<JobFunction, RegExp> = {
  Engineering: /\b(engineering|eng|cto|chief technology officer)\b/i,
  Product: /\b(product|cpo|chief product officer)\b/i,
  Sales: /\b(sales|cro|chief revenue officer|chief sales officer)\b/i,
  Marketing: /\b(marketing|mktg|cmo|chief marketing officer)\b/i,
  Finance: /\b(finance|cfo|chief financial officer)\b/i,
  "Customer Success": /\b(customer success|cs|cco|chief customer officer)\b/i,
};

const STAGE_WORDS: Record<SearchStage, RegExp> = {
  contacted: /\b(contacted|reached out|initial outreach|approached)\b/i,
  screened: /\b(screened|screening|phone screen)\b/i,
  interviewed: /\b(interviewed|interviews?|interviewing)\b/i,
  shortlisted: /\bshort-?list(ed)?\b/i,
  finalist: /\b(finalist|final round|final two|final stage)\b/i,
  placed: /\bplaced\b/i,
};
const REASON_WORDS: Record<Reason, RegExp> = {
  compensation: /\b(comp|compensation|salary|money|pay)\b/i,
  location: /\blocation\b/i,
  timing: /\btiming\b/i,
  "client chose someone else": /\b(client (chose|went|picked|preferred)|went with (someone|another)|chose (someone|another))\b/i,
  "candidate withdrew": /\b(withdrew|withdrawn|pulled out)\b/i,
};
const NOT_PLACED = /\b(not placed|wasn't placed|was not placed|didn't get placed|never placed)\b/gi;
const SEARCH_WORDS = /\b(interview\w*|short-?list\w*|finalist|final (round|two|stage)|placed|placement|offer|withdr\w*|pulled out|screen(ed|ing)|reached out|searches|search (for|at|with)|our search|client)\b/gi;

const SETTLED = /\b(not looking|isn't looking|happy where|settled|staying put)\b/i;
const OPEN = /\bopen\b/i;
const ACTIVE = /\b(actively|on the market|in the market|(?<!(not|n't|rather than|no) )job[- ]hunting|interviewing (elsewhere|around))\b/i;
const LOOKING_FOR = /\blooking for\b/i;

const PAY_WORDS = /\b(salary|comp|compensation|base salary|ote|package|bonus|(?<!private[- ])equity|pay|paid)\b/i;
const MOVE_WORDS = /\b(relocat\w*|(would|willing to|happy to|open to|wants? to|keen to|could|might) move|moving (to|abroad|cities|city|countries))\b/i;
const NEXT_WORDS =
  /\b(next (role|step|move|seat|job)|step(ping)? up|ambition\w*|aspir\w*|aiming for|wants? (a|an|the) (\w+ ){0,4}(role|seat|job|position)|wants to (be|become|step|move))\b/i;
const PROMOTION_WORDS = /\bpromot\w*/i;
const STAGE_DETAIL = /\b(series [a-e]|seed|pre-seed|ipo|publicly (listed|traded)|public company|listed)\b/i;
const OWNERSHIP_DETAIL = /\b(pe[- ]backed|private[- ]equity|vc[- ]backed|venture[- ]backed|bootstrapped|self-funded|family-owned)\b/i;
const HEADCOUNT_DETAIL = /\b(\d[\d,]* (people|employees|staff|heads)|headcount)\b/i;
const INDUSTRY_DETAIL = new RegExp(
  `\\b(${[...INDUSTRIES, "health tech", "developer tools", "cyber", "ecommerce", "saas", "ai"].map((word) => word.replace(/[-]/g, "[- ]?")).join("|")})\\b`,
  "i",
);
const TIME_WORDS =
  /\b((last|next|this) (year|quarter|month|spring|summer|autumn|fall|winter)|q[1-4]|january|february|march|april|june|july|august|september|october|november|december|(years?|months?|weeks?) (ago|in)|several years|a few years)\b/i;
// Places outside the firm's cities, or regions that point at several of them.
const OTHER_PLACES = [
  "Europe", "Asia", "America", "the States", "the US", "USA", "California", "East Coast", "West Coast", "Bay Area", "Brooklyn",
  "Manhattan", "Hackney", "Dubai", "Sydney", "Tokyo", "Mumbai", "Bangalore", "Hong Kong", "Zurich", "Madrid", "Lisbon",
  "Stockholm", "Copenhagen", "Munich", "Barcelona", "Milan", "Vancouver", "Montreal", "Miami", "Portland", "Scotland",
  "Spain", "Italy", "Portugal", "India", "Japan", "Australia", "Mexico", "Brazil", "Florida", "New Jersey",
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const mentions = (text: string, name: string, flags = "i") => new RegExp(`(^|[^A-Za-z])${escape(name)}($|[^A-Za-z])`, flags).test(text);

// Money in thousands of dollars: "$275k", "275k", "$275,000", and both ends of "$250-280k".
export function payFigures(text: string): number[] {
  const figures: number[] = [];
  for (const match of text.matchAll(/\$\s?(\d{2,3}(?:\.\d+)?)\s?(?:k|K)?\s?(?:-|–|to)\s?\$?\s?(\d{2,3}(?:\.\d+)?)\s?(?:k|K)\b/g)) {
    figures.push(Number(match[1]), Number(match[2]));
  }
  const rest = text.replace(/\$\s?(\d{2,3}(?:\.\d+)?)\s?(?:k|K)?\s?(?:-|–|to)\s?\$?\s?(\d{2,3}(?:\.\d+)?)\s?(?:k|K)\b/g, " ");
  for (const match of rest.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+)\b/g)) figures.push(Number(match[1]?.replace(/,/g, "")) / 1000);
  for (const match of rest.matchAll(/\$?\s?\b(\d{2,3}(?:\.\d+)?)\s?(?:k|K)\b\+?/g)) figures.push(Number(match[1]));
  return figures;
}

const levelsIn = (text: string): Set<Level> => {
  const found = new Set<Level>();
  let rest = text;
  for (const [level, pattern] of LEVEL_PATTERNS) {
    if (pattern.test(rest)) found.add(level);
    pattern.lastIndex = 0;
    rest = rest.replace(pattern, " ");
  }
  return found;
};

export const titleIn = (text: string, jobFunction: JobFunction, level: Level) =>
  titleVariants(jobFunction, level).some((title) => mentions(text, title)) || (levelsIn(text).has(level) && FUNCTION_WORDS[jobFunction].test(text));

// Checks one note against its plan with fixed word lists. It is deliberately strict: a finding is
// a place to look, and some are false alarms that a reader clears.
export function scanNote(text: string, note: NoteInput, allCompanies: string[]): ScanFinding[] {
  const findings: ScanFinding[] = [];
  const add = (kind: string, detail: string) => findings.push({ problem: "added", kind, detail });
  const miss = (kind: string, detail: string) => findings.push({ problem: "missing", kind, detail });
  const facts = note.facts;
  const has = <K extends FactDetail["kind"]>(kind: K) => facts.filter((fact): fact is Extract<FactDetail, { kind: K }> => fact.kind === kind);

  const seats = has("seat");
  const candidacies = has("candidacy");
  const companyDetails = has("company");
  const nextSeats = has("next seat");
  const availability = has("availability")[0];
  const pay = has("pay")[0];
  const relocation = has("relocation")[0];

  const allowedCompanies = new Set([...seats, ...candidacies, ...companyDetails].map((fact) => fact.company));
  for (const company of allCompanies) {
    if (allowedCompanies.has(company)) continue;
    const firstWord = company.split(" ")[0] ?? company;
    if (mentions(text, company) || mentions(text, firstWord, "")) add("company", company);
  }

  const allowedLevels = new Set<Level>([...seats, ...nextSeats, ...candidacies].map((fact) => fact.level));
  for (const level of levelsIn(text)) if (!allowedLevels.has(level)) add("job or level", level);
  if (seats.length === 0 && PROMOTION_WORDS.test(text)) add("job or level", "promotion");

  const allowedYears = new Set(
    facts.flatMap((fact) => (fact.kind === "seat" ? [fact.startYear, fact.endYear] : fact.kind === "candidacy" ? [fact.year] : [])).map(String),
  );
  for (const year of text.match(/\b(19|20)\d\d\b/g) ?? []) if (!allowedYears.has(year)) add("year", year);
  if (TIME_WORDS.test(text)) add("time", text.match(TIME_WORDS)?.[0] ?? "");

  const allowedPlaces = new Set(relocation?.cities.flatMap((city) => [city, ...CITY_ALIASES[city]]) ?? []);
  const places = [...CITIES, ...CITIES.flatMap((city) => CITY_ALIASES[city]), ...OTHER_PLACES];
  for (const place of places) {
    const bare = place.replace(/^the /, "");
    if (!allowedPlaces.has(place) && !allowedPlaces.has(`the ${bare}`) && mentions(text, bare, "")) add("place", place);
  }
  if (!relocation && !seats.some((seat) => seat.newMove) && MOVE_WORDS.test(text)) add("relocation", text.match(MOVE_WORDS)?.[0] ?? "");
  if (relocation) {
    for (const city of relocation.cities) {
      if (![city, ...CITY_ALIASES[city]].some((name) => mentions(text, name.replace(/^the /, "")))) miss("relocation", city);
    }
  }

  const reasonComp = candidacies.some((fact) => fact.reason === "compensation");
  const figures = payFigures(text);
  if (pay) {
    const inBand = (k: number) => k >= pay.fromK && (pay.topK === null || k < pay.topK);
    if (figures.length === 0 || !figures.every(inBand)) miss("pay", `${figures.join(", ") || "no figure"} for ${pay.fromK}k to ${pay.topK ?? "more"}`);
  } else if (figures.length > 0 || (!reasonComp && PAY_WORDS.test(text))) {
    add("pay", figures.length > 0 ? figures.map((k) => `${k}k`).join(", ") : (text.match(PAY_WORDS)?.[0] ?? ""));
  }

  // "actively interviewing" is availability, not a past search.
  const withoutActive = text.replace(/\bactively interviewing\b/gi, " ");
  // "not out there job hunting" or "rather than actively searching" deny the active marker, up to
  // the end of the clause.
  const undenied = text.replace(/(?:\bnot|n't|\brather than|\bnever|\bnor)\b[^.;!?,]*/gi, " ");
  const markers = {
    settled: SETTLED.test(text),
    open: OPEN.test(text),
    "actively looking": ACTIVE.test(undenied) || (LOOKING_FOR.test(text) && !/\bnot looking for\b/i.test(text)),
  };
  if (availability) {
    if (!markers[availability.availability]) miss("availability", availability.availability);
    for (const [other, present] of Object.entries(markers)) if (other !== availability.availability && present) add("availability", other);
  } else {
    for (const [other, present] of Object.entries(markers)) if (present) add("availability", other);
  }

  for (const next of nextSeats) if (!titleIn(text, next.function, next.level)) miss("next role", `${next.level} ${next.function}`);
  if (nextSeats.length === 0 && NEXT_WORDS.test(text)) add("next role", text.match(NEXT_WORDS)?.[0] ?? "");

  for (const seat of seats) {
    const years = seat.held === "before" ? [seat.startYear, seat.endYear] : [seat.startYear];
    const gaps = [
      !mentions(text, seat.company) && "company in full",
      !titleIn(text, seat.function, seat.level) && "title",
      ...years.filter((year) => !text.includes(String(year))).map((year) => `year ${year}`),
    ].filter(Boolean);
    if (gaps.length > 0) miss("seat", `${seat.level} ${seat.function} at ${seat.company}: no ${gaps.join(", ")}`);
  }

  const detailWords = { stage: STAGE_DETAIL, ownership: OWNERSHIP_DETAIL, revenue: /\$\s?\d+\s?(?:-|–|to)?\s?\$?\d*\s?(m|million)\b|\brevenue\b(?! officer)/i };
  for (const [attribute, pattern] of Object.entries(detailWords)) {
    // A public company's listing is both its funding stage and its ownership.
    const planned = companyDetails.some((fact) => fact.attribute === attribute || (attribute === "stage" && fact.value === "public"));
    if (!planned && pattern.test(text)) add("company detail", text.match(pattern)?.[0] ?? attribute);
  }
  if (HEADCOUNT_DETAIL.test(text)) add("company detail", text.match(HEADCOUNT_DETAIL)?.[0] ?? "headcount");
  if (INDUSTRY_DETAIL.test(text)) add("company detail", text.match(INDUSTRY_DETAIL)?.[0] ?? "industry");
  for (const detail of companyDetails) {
    if (!mentions(text, detail.company) || !detailStated(text, detail)) miss("company detail", `${detail.company} ${detail.attribute} ${detail.value}`);
  }

  if (candidacies.length === 0) {
    const words = withoutActive.match(SEARCH_WORDS);
    if (words) add("past search", words[0] ?? "");
  }
  for (const candidacy of candidacies) {
    const placedText = withoutActive.replace(NOT_PLACED, " ");
    const reached = SEARCH_STAGES.filter((stage) => STAGE_WORDS[stage].test(stage === "placed" ? placedText : withoutActive));
    const highest = reached.at(-1);
    const gaps = [
      !mentions(text, candidacy.company) && "client in full",
      !titleIn(text, candidacy.function, candidacy.level) && "role",
      highest !== candidacy.stage && `stage (${highest ?? "none"} for ${candidacy.stage})`,
      candidacy.reason !== null && !REASON_WORDS[candidacy.reason].test(text) && `reason (${candidacy.reason})`,
    ].filter(Boolean);
    if (gaps.length > 0) miss("past search", `${candidacy.company}: ${gaps.join(", ")}`);
  }

  const known = new Set([...allowedYears, ...figures.map(String)]);
  const stray = (text.replace(/\$\s?[\d,.]+\s?(?:-|–|to)?\s?\$?[\d,.]*\s?(k|m|million)?\b\+?/gi, " ").match(/\b\d[\d,.]*\b/g) ?? []).filter(
    (number) => !known.has(number),
  );
  if (stray.length > 0) add("number", stray.join(", "));
  return findings;
}

export function detailStated(text: string, fact: Extract<FactDetail, { kind: "company" }>): boolean {
  const value = fact.value;
  if (fact.attribute === "stage") {
    if (value === "Public") return /\bpublic(ly)?\b|\blisted\b/i.test(text);
    if (value === "Series D+") return /\bseries d\b/i.test(text);
    return new RegExp(`\\b${escape(value)}\\b`, "i").test(text);
  }
  if (fact.attribute === "ownership") {
    return {
      "venture-backed": /\b(venture|vc)[- ]backed\b/i,
      "private-equity-backed": /\b(pe|private[- ]equity)[- ]backed\b|\bprivate equity\b/i,
      public: /\bpublic(ly)?\b/i,
      bootstrapped: /\bbootstrapped\b/i,
    }[value]?.test(text) ?? false;
  }
  const numbers = value.match(/\d+/g) ?? [];
  return numbers.every((number) => new RegExp(`\\$?${number}\\s?(m|million)?\\b`, "i").test(text)) && /\b(m|million)\b|\dm\b/i.test(text);
}
