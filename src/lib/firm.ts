import { createHash } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { answerKey, type Brief, type SeatRule } from "./briefs";
import type { Database } from "./db";
import { COMPANY_SUFFIXES, COMPANY_WORDS, FIRST_NAMES, LAST_NAMES, REAL_COMPANY_BLOCKLIST } from "./firm-lists";

// The firm's "today". Fixed so the same seed always gives the same firm, whenever it runs.
export const FIRM_YEAR = 2026;

// Companies are a fixed universe, the same at every firm size, so a person's employers never
// depend on how many people are generated.
const COMPANY_COUNT = 3000;

export const FUNCTIONS = ["Engineering", "Product", "Sales", "Marketing", "Finance", "Customer Success"] as const;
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
export const STAGES = ["Seed", "Series A", "Series B", "Series C", "Series D+", "Public"] as const;

export type JobFunction = (typeof FUNCTIONS)[number];
export type Level = (typeof LEVELS)[number];
export type Industry = (typeof INDUSTRIES)[number];
export type Stage = (typeof STAGES)[number];

export type CompanyFacts = { id: number; industry: Industry; stage: Stage };
export type Seat = { function: JobFunction; level: Level; companyId: number; startYear: number; endYear: number | null };
export type PersonFacts = { id: number; seats: Seat[] };

export type VisibleCompany = { id: number; name: string; industry: Industry; stage: Stage | null };
export type WorkRow = { companyId: number; title: string; startYear: number; endYear: number | null };
export type VisiblePerson = { id: number; name: string; headline: string; workHistory: WorkRow[] };

export type Firm = {
  seed: number;
  companies: CompanyFacts[];
  people: PersonFacts[];
  visible: { companies: VisibleCompany[]; people: VisiblePerson[] };
};

// Share of people given a planted seat for one of the briefs: a true match or a near-miss.
const PLANT_RATE = 0.25;
const PLANT_VARIANTS = [
  ["match", 4],
  ["wrong-years", 3],
  ["wrong-function", 3],
] as const;
// Share of companies whose funding stage is missing from the visible record.
const MISSING_STAGE_RATE = 0.2;
// Share of seats whose visible title is a variant instead of the plain form ("VP Engineering").
const TITLE_VARIANT_RATE = 0.5;

const STAGE_WEIGHTS: (readonly [Stage, number])[] = [
  ["Seed", 10],
  ["Series A", 18],
  ["Series B", 20],
  ["Series C", 18],
  ["Series D+", 14],
  ["Public", 20],
];

export function generateFirm({ seed, size, briefs }: { seed: number; size: number; briefs: Brief[] }): Firm {
  const companies = Array.from({ length: COMPANY_COUNT }, (_, index): CompanyFacts => {
    const id = index + 1;
    return {
      id,
      industry: randomFor(seed, "company", id, "industry").pick(INDUSTRIES),
      stage: randomFor(seed, "company", id, "stage").weighted(STAGE_WEIGHTS),
    };
  });
  const names = companyNames(seed);
  const visibleCompanies = companies.map((company, index): VisibleCompany => {
    const name = names[index];
    const missingStage = randomFor(seed, "company", company.id, "visible-stage").chance(MISSING_STAGE_RATE);
    return { id: company.id, name, industry: company.industry, stage: missingStage ? null : company.stage };
  });

  const plants = briefs.map(({ id, rule }) => {
    const companyIds = companies.filter((company) => companyMatches(company, rule)).map((company) => company.id);
    if (companyIds.length === 0) throw new Error(`Brief ${id} matches no company, so nobody can be planted for it`);
    return { rule, companyIds };
  });

  const people = Array.from({ length: size }, (_, index) => generatePerson(seed, index + 1, plants));
  const companyNamesById = new Map(visibleCompanies.map((company) => [company.id, company.name]));
  return {
    seed,
    companies,
    people,
    visible: { companies: visibleCompanies, people: people.map((person) => visiblePerson(seed, person, companyNamesById)) },
  };
}

// Replaces the firm in the database, hidden facts, visible record and answer keys together. It
// deletes only tables the generator itself fills, never stored runs or the spend ledger.
export async function writeFirm(db: Kysely<Database>, firm: Firm, briefs: Brief[]): Promise<void> {
  const companies = new Map(firm.visible.companies.map((company) => [company.id, company]));
  await db.transaction().execute(async (trx) => {
    const tables = ["hidden.answer_key", "hidden.seat", "hidden.company", "hidden.firm"];
    for (const table of [...tables, "visible.chunk", "visible.work_history", "visible.person", "visible.company"]) {
      await sql`delete from ${sql.table(table)}`.execute(trx);
    }

    await trx.insertInto("hidden.firm").values({ seed: firm.seed, people: firm.people.length }).execute();
    for (const rows of batches(firm.companies)) await trx.insertInto("hidden.company").values(rows).execute();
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
    const keys = briefs.flatMap((brief) => answerKey(brief.rule, firm).map((id) => ({ brief_id: brief.id, person_id: id })));
    for (const rows of batches(keys)) await trx.insertInto("hidden.answer_key").values(rows).execute();

    for (const rows of batches(firm.visible.companies)) await trx.insertInto("visible.company").values(rows).execute();
    const people = firm.visible.people.map(({ id, name, headline }) => ({ id, name, headline }));
    for (const rows of batches(people)) await trx.insertInto("visible.person").values(rows).execute();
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
    const chunks = firm.visible.people.map((person) => ({
      person_id: person.id,
      kind: "profile" as const,
      body: profileChunk(person, companies),
    }));
    for (const rows of batches(chunks)) await trx.insertInto("visible.chunk").values(rows).execute();
  });
}

// The profile chunk: a context line, the headline, then the whole visible work history, newest
// first, with what the CRM's company record shows next to each job.
function profileChunk(person: VisiblePerson, companies: Map<number, VisibleCompany>): string {
  const jobs = person.workHistory.toReversed().map((row) => {
    const company = companies.get(row.companyId);
    if (!company) throw new Error(`Person ${person.id} worked at unknown company ${row.companyId}`);
    const details = company.stage ? `${company.industry}, ${company.stage}` : company.industry;
    return `${row.title}, ${company.name} (${details}), ${row.startYear} to ${row.endYear ?? "present"}`;
  });
  const currentTitle = person.workHistory.at(-1)?.title ?? "";
  return [`${person.name} · ${currentTitle} · profile · ${FIRM_YEAR}`, person.headline, "Work history:", ...jobs].join("\n");
}

function* batches<T>(rows: T[], size = 1000): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

function companyMatches(company: CompanyFacts, rule: SeatRule): boolean {
  return company.industry === rule.company.industry && (rule.company.stage === undefined || company.stage === rule.company.stage);
}

function generatePerson(seed: number, id: number, plants: { rule: SeatRule; companyIds: number[] }[]): PersonFacts {
  const career = randomFor(seed, "person", id, "career");
  let jobFunction = career.pick(FUNCTIONS);
  const seatCount = career.int(2, 5);

  // Built from the current seat backwards. A job change shares its year: one seat ends in the
  // year the next one starts.
  const years: { startYear: number; endYear: number | null }[] = [];
  let startYear = FIRM_YEAR - career.int(0, 6);
  years.push({ startYear, endYear: null });
  while (years.length < seatCount) {
    const endYear = startYear;
    startYear = endYear - career.int(1, 6);
    years.unshift({ startYear, endYear });
  }

  // Careers move up: levels never fall from one seat to the next.
  const firstLevel = career.weighted([
    [0, 5],
    [1, 3],
    [2, 2],
  ] as const);
  const lastLevel = Math.min(LEVELS.length - 1, firstLevel + career.int(0, 3));
  const levels = years.map((_, i) => firstLevel + Math.round(((lastLevel - firstLevel) * i) / Math.max(1, seatCount - 1)));

  const companyIds: number[] = [];
  for (let i = 0; i < seatCount; i++) {
    let companyId = career.int(1, COMPANY_COUNT);
    while (companyId === companyIds[i - 1]) companyId = career.int(1, COMPANY_COUNT);
    companyIds.push(companyId);
  }

  // Planting: some people get one seat built to match a brief's rule, or to miss it in exactly
  // one way. Their answer-key membership is still decided only by running the rule afterwards.
  const plant = randomFor(seed, "person", id, "plant");
  if (plants.length > 0 && plant.chance(PLANT_RATE)) {
    const { rule, companyIds: ruleCompanies } = plant.pick(plants);
    const variant = plant.weighted(PLANT_VARIANTS);
    const overlapsWindow = (seat: { startYear: number; endYear: number | null }) =>
      seat.startYear <= rule.to && (seat.endYear ?? FIRM_YEAR) >= rule.from;
    const candidates = years.flatMap((seat, i) => (overlapsWindow(seat) === (variant !== "wrong-years") ? [i] : []));
    if (candidates.length > 0) {
      const pinned = plant.pick(candidates);
      const pinnedLevel = LEVELS.indexOf(plant.pick(rule.levels));
      for (let i = 0; i < seatCount; i++) {
        levels[i] = i < pinned ? Math.min(levels[i], pinnedLevel) : i > pinned ? Math.max(levels[i], pinnedLevel) : pinnedLevel;
      }
      companyIds[pinned] = plant.pick(ruleCompanies);
      jobFunction = variant === "wrong-function" ? plant.pick(FUNCTIONS.filter((f) => f !== rule.function)) : rule.function;
    }
  }

  const seats = years.map(
    (seatYears, i): Seat => ({ function: jobFunction, level: LEVELS[levels[i]], companyId: companyIds[i], ...seatYears }),
  );
  return { id, seats };
}

function visiblePerson(seed: number, person: PersonFacts, companyNames: Map<number, string>): VisiblePerson {
  const firstName = randomFor(seed, "person", person.id, "first-name").pick(FIRST_NAMES);
  const lastName = randomFor(seed, "person", person.id, "last-name").pick(LAST_NAMES);
  const workHistory = person.seats.map((seat, i): WorkRow => {
    const variants = titleVariants(seat.function, seat.level);
    const titles = randomFor(seed, "person", person.id, "title", i);
    const title = titles.chance(TITLE_VARIANT_RATE) ? titles.pick(variants.slice(1)) : variants[0];
    return { companyId: seat.companyId, title, startYear: seat.startYear, endYear: seat.endYear };
  });
  const current = workHistory.at(-1);
  if (!current) throw new Error(`Person ${person.id} has no seats`);
  const headline = `${current.title} at ${companyNames.get(current.companyId)}`;
  return { id: person.id, name: `${firstName} ${lastName}`, headline, workHistory };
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
      return [`SVP ${f}`, `SVP of ${f}`, `Senior Vice President, ${f}`, `Head of ${f}`];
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

type Random = {
  next: () => number;
  int: (min: number, max: number) => number;
  chance: (probability: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
  weighted: <T>(entries: readonly (readonly [T, number])[]) => T;
};

// Every random choice draws from its own stream, keyed by the seed, the person or company, and
// the purpose. Adding people, companies or new kinds of facts therefore never shifts the choices
// already made for anything else.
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
      roll -= weight;
      if (roll < 0) return value;
    }
    const last = entries.at(-1);
    if (!last) throw new Error("Cannot pick from an empty list");
    return last[0];
  };
  return { next, int, chance: (probability) => next() < probability, pick, weighted };
}
