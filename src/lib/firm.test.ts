import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { answerKey, BRIEFS, indexFacts, matchesRule, nearMisses } from "./briefs";
import { FIRM_YEAR, FUNCTIONS, LEVELS, REASONS, SEARCH_STAGES, type Candidacy, type JobFunction, type Level, type SearchStage, type Seat } from "./facts";
import { REAL_COMPANY_BLOCKLIST } from "./firm-lists";
import {
  FULL_SIZE,
  generateFirm,
  isBlockedCompanyName,
  isStale,
  REASON_PHRASES,
  STAGE_PHRASES,
  titleVariants,
  type Firm,
  type NoteFact,
} from "./firm";

describe("generateFirm", () => {
  it("gives the same firm for the same seed", () => {
    expect(generateFirm({ seed: 7, size: 60, briefs: BRIEFS })).toEqual(generateFirm({ seed: 7, size: 60, briefs: BRIEFS }));
  });

  it("leaves earlier people, every company and every past search unchanged when the firm grows", () => {
    const small = generateFirm({ seed: 7, size: 60, briefs: BRIEFS });
    const large = generateFirm({ seed: 7, size: 240, briefs: BRIEFS });

    expect(large.people.slice(0, 60)).toEqual(small.people);
    expect(large.notePlans.slice(0, 60)).toEqual(small.notePlans);
    expect(large.visible.people.slice(0, 60)).toEqual(small.visible.people);
    expect(large.companies).toEqual(small.companies);
    expect(large.visible.companies).toEqual(small.visible.companies);
    expect(large.searches).toEqual(small.searches);
  });

  it("gives a different firm for a different seed", () => {
    const a = generateFirm({ seed: 7, size: 60, briefs: BRIEFS });
    const b = generateFirm({ seed: 8, size: 60, briefs: BRIEFS });
    expect(b.people).not.toEqual(a.people);
  });
});

// The full firm the benchmark uses. Generating it takes a few seconds.
const firm = generateFirm({ seed: 1, size: FULL_SIZE, briefs: BRIEFS });
const index = indexFacts(firm);
const keys = new Map(BRIEFS.map((brief) => [brief.id, answerKey(brief.rule, firm)]));

describe("the full firm", () => {
  // Notes are written once, from these facts, and paid for. Any change to the generator that
  // changes seed 1 would make those notes untrue, so it must fail here first.
  it("is frozen: seed 1 always gives exactly these people", () => {
    const { companies, searches, people, notePlans, visible } = firm;
    const hash = createHash("sha256").update(JSON.stringify({ companies, searches, people, notePlans, visible })).digest("hex");
    expect(hash).toBe("f2f6fd0b38f42f258d751fc0d6e9598f8bccc4d5cfe3c3136a8865154c4c5a6b");
  });

  it("gives every brief an answer key of 10 to 80 people", () => {
    const sizes = Object.fromEntries(BRIEFS.map((brief) => [brief.id, keys.get(brief.id)?.length ?? 0]));
    for (const [id, size] of Object.entries(sizes)) {
      expect(size, id).toBeGreaterThanOrEqual(10);
      expect(size, id).toBeLessThanOrEqual(80);
    }
  });

  it("plants at least 10 near-misses for every brief, each failing only the condition it was built to fail", () => {
    for (const brief of BRIEFS) {
      const nearMissPlants = firm.plants.filter((plant) => plant.briefId === brief.id && plant.broken !== null);
      expect(nearMissPlants.length, brief.id).toBeGreaterThanOrEqual(10);
      for (const plant of nearMissPlants) {
        const person = firm.people[plant.personId - 1];
        expect(matchesRule(brief.rule, person, index), `${brief.id} ${plant.personId}`).toBe(false);
        const neighbours = nearMisses(brief.rule).filter((neighbour) => neighbour.condition === plant.broken);
        expect(
          neighbours.some((neighbour) => matchesRule(neighbour.rule, person, index)),
          `${brief.id} ${plant.personId}`,
        ).toBe(true);
      }
    }
  });

  it("puts every planted match in its brief's answer key", () => {
    for (const plant of firm.plants.filter((plant) => plant.broken === null)) {
      expect(keys.get(plant.briefId), `${plant.briefId} ${plant.personId}`).toContain(plant.personId);
    }
  });
});

// Reads a person's hidden facts back from what a recruiter could read: their visible record, and the
// facts their planned notes will carry. If this gives back exactly the hidden facts, then every
// answer-key person has evidence for each tested fact, and nothing visible suggests a match that
// is not there.
const titleMeaning = new Map<string, { function: JobFunction; level: Level }[]>();
for (const f of FUNCTIONS) {
  for (const level of LEVELS) {
    for (const title of titleVariants(f, level)) titleMeaning.set(title, [...(titleMeaning.get(title) ?? []), { function: f, level }]);
  }
}
const boundary = (text: string, phrase: string) =>
  new RegExp(`(^|[^A-Za-z])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z]|$)`).test(text);

function readPastSearch(text: string): Candidacy {
  const roles = [...titleMeaning.keys()].filter((title) => boundary(text, title)).sort((a, b) => b.length - a.length);
  const role = titleMeaning.get(roles[0] ?? "")?.[0];
  const client = firm.visible.companies
    .filter((company) => text.includes(company.name))
    .sort((a, b) => b.name.length - a.name.length)[0];
  const year = Number(text.match(/\b(19|20)\d\d\b/)?.[0]);
  const search = firm.searches.filter(
    (candidate) =>
      candidate.year === year && candidate.companyId === client?.id && candidate.function === role?.function && candidate.level === role?.level,
  );
  if (search.length !== 1) throw new Error(`"${text}" names ${search.length} past searches`);
  const outcome = text.replaceAll("not placed", "");
  const stages = SEARCH_STAGES.filter((stage) => STAGE_PHRASES[stage].some((phrase) => outcome.includes(phrase)));
  const reasons = REASONS.filter((reason) =>
    REASON_PHRASES[reason].some((phrase) => boundary(outcome, phrase)),
  );
  if (stages.length !== 1 || reasons.length > 1) throw new Error(`"${text}" does not name one stage and at most one reason`);
  const stage: SearchStage = stages[0] ?? "contacted";
  if ((stage === "placed") !== !text.includes("not placed")) throw new Error(`"${text}" contradicts its own outcome`);
  return { searchId: search[0]?.id ?? 0, stage, reason: reasons[0] ?? null };
}

function readBack(personIndex: number) {
  const visible = firm.visible.people[personIndex];
  const truth = firm.people[personIndex];
  const notes = firm.notePlans[personIndex] ?? [];
  const carried = notes.flatMap((note) => note.facts);
  const carries = (fact: NoteFact) => carried.some((other) => JSON.stringify(other) === JSON.stringify(fact));

  const seats: Seat[] = visible.workHistory.map((row) => {
    const meanings = titleMeaning.get(row.title) ?? [];
    if (meanings.length !== 1) throw new Error(`Title "${row.title}" has ${meanings.length} meanings`);
    const [meaning] = meanings;
    return { function: meaning.function, level: meaning.level, companyId: row.companyId, startYear: row.startYear, endYear: row.endYear };
  });
  for (const fact of carried) {
    if (fact.kind !== "seat" || fact.seat <= seats.length) continue;
    const newer = truth.seats[fact.seat - 1];
    const last = seats.at(-1);
    if (last && newer) last.endYear = newer.startYear;
    if (newer) seats.push(newer);
  }

  const companies = [...new Set(truth.seats.map((seat) => seat.companyId))].map((id) => {
    const shown = firm.visible.companies[id - 1];
    const real = firm.companies[id - 1];
    const ownership = shown.ownership ?? (carries({ kind: "company", companyId: id, attribute: "ownership" }) ? real.ownership : undefined);
    const noStage = ownership === "private-equity-backed" || ownership === "bootstrapped";
    return {
      id,
      industry: shown.industry,
      stage: shown.stage ?? (carries({ kind: "company", companyId: id, attribute: "stage" }) ? real.stage : noStage ? null : undefined),
      ownership,
      revenue: shown.revenue ?? (carries({ kind: "company", companyId: id, attribute: "revenue" }) ? real.revenue : undefined),
      headcount: shown.headcount,
      hq: shown.hq,
    };
  });

  return {
    person: {
      id: visible.id,
      seats,
      location: visible.location,
      relocatesTo: carries({ kind: "relocation" }) ? truth.relocatesTo : [],
      availability: carries({ kind: "availability" }) ? truth.availability : undefined,
      payFromK: carries({ kind: "pay" }) ? truth.payFromK : undefined,
      wantsNext: carries({ kind: "next seat" }) ? truth.wantsNext : undefined,
      candidacies: visible.pastSearches.map((entry) => readPastSearch(entry.text)).sort((a, b) => a.searchId - b.searchId),
    },
    companies,
  };
}

describe("the visible record and the note plan", () => {
  it("together carry every hidden fact a brief can test, for every person, so every answer-key person has evidence", () => {
    for (let i = 0; i < firm.people.length; i++) {
      const truth = firm.people[i];
      const { person, companies } = readBack(i);
      expect(person, `person ${truth.id}`).toEqual(truth);
      for (const company of companies) expect(company, `person ${truth.id}`).toEqual(firm.companies[company.id - 1]);
    }
  });
});

describe("the note plan", () => {
  const recentFacts: NoteFact["kind"][] = ["availability", "pay", "next seat", "relocation", "company"];

  it("gives each person 2 to 4 notes, each carrying facts no newer than its own date", () => {
    firm.people.forEach((person, i) => {
      const notes = firm.notePlans[i] ?? [];
      expect(notes.length).toBeGreaterThanOrEqual(2);
      expect(notes.length).toBeLessThanOrEqual(4);
      const current = person.seats.at(-1);
      for (const note of notes) {
        expect(note.facts.length).toBeGreaterThan(0);
        expect(note.writtenOn <= `${FIRM_YEAR}-11-30`).toBe(true);
        const year = Number(note.writtenOn.slice(0, 4));
        for (const fact of note.facts) {
          if (recentFacts.includes(fact.kind)) expect(year).toBeGreaterThanOrEqual(Math.max(FIRM_YEAR - 1, current?.startYear ?? 0));
          if (fact.kind === "seat") expect(year).toBeGreaterThanOrEqual(person.seats[fact.seat - 1]?.startYear ?? Infinity);
          if (fact.kind === "candidacy") {
            expect(person.candidacies.map((candidacy) => candidacy.searchId)).toContain(fact.searchId);
            expect(year).toBeGreaterThanOrEqual(firm.searches[fact.searchId - 1]?.year ?? Infinity);
          }
          if (fact.kind === "company") expect(person.seats.map((seat) => seat.companyId)).toContain(fact.companyId);
        }
      }
      expect(notes.map((note) => note.seq)).toEqual(notes.map((_, j) => j + 1));
      expect(notes.map((note) => note.writtenOn)).toEqual(notes.map((note) => note.writtenOn).sort());
    });
  });
});

describe("the visible record's planned mess", () => {
  const share = (part: number, whole: number) => part / whole;

  it("leaves about 15% of profiles stale, missing the newest seat", () => {
    const stale = firm.people.filter((person, i) => firm.visible.people[i].workHistory.length < person.seats.length);
    expect(stale.every((person) => isStale(firm.seed, person))).toBe(true);
    expect(share(stale.length, firm.people.length)).toBeGreaterThan(0.13);
    expect(share(stale.length, firm.people.length)).toBeLessThan(0.17);
  });

  it("writes about half of all seats with a title variant instead of the plain form", () => {
    const rows = firm.people.flatMap((person, i) =>
      firm.visible.people[i].workHistory.map((row, j) => ({ seat: person.seats[j], title: row.title })),
    );
    const variants = rows.filter(({ seat, title }) => title !== titleVariants(seat.function, seat.level)[0]).length;
    expect(share(variants, rows.length)).toBeGreaterThan(0.45);
    expect(share(variants, rows.length)).toBeLessThan(0.55);
  });

  it("leaves funding stage off about a fifth of companies that have one, ownership off a tenth and revenue off a quarter", () => {
    const pairs = firm.companies.map((company, i) => ({ company, shown: firm.visible.companies[i] }));
    const withStage = pairs.filter(({ company }) => company.stage !== null);
    expect(share(withStage.filter(({ shown }) => shown.stage === null).length, withStage.length)).toBeGreaterThan(0.17);
    expect(share(withStage.filter(({ shown }) => shown.stage === null).length, withStage.length)).toBeLessThan(0.23);
    expect(share(pairs.filter(({ shown }) => shown.ownership === null).length, pairs.length)).toBeGreaterThan(0.08);
    expect(share(pairs.filter(({ shown }) => shown.ownership === null).length, pairs.length)).toBeLessThan(0.12);
    expect(share(pairs.filter(({ shown }) => shown.revenue === null).length, pairs.length)).toBeGreaterThan(0.22);
    expect(share(pairs.filter(({ shown }) => shown.revenue === null).length, pairs.length)).toBeLessThan(0.28);
    for (const { company, shown } of pairs) {
      for (const key of ["industry", "stage", "ownership", "revenue", "headcount", "hq"] as const) {
        if (shown[key] !== null) expect(shown[key]).toBe(company[key]);
      }
    }
  });

  it("uses no name of a well-known real company", () => {
    expect(isBlockedCompanyName("Stripe")).toBe(true);
    expect(isBlockedCompanyName("Juniper Networks")).toBe(true);
    expect(isBlockedCompanyName("Sycamore Networks")).toBe(true);
    expect(isBlockedCompanyName("Kestrel Labs")).toBe(false);
    for (const company of firm.visible.companies) expect(isBlockedCompanyName(company.name)).toBe(false);
    expect(new Set(firm.visible.companies.map((company) => company.name)).size).toBe(firm.visible.companies.length);
    expect(REAL_COMPANY_BLOCKLIST.length).toBeGreaterThan(100);
  });
});

describe("careers and companies", () => {
  it("never overlap jobs, never step down a level and keep one function", () => {
    for (const person of firm.people) {
      expect(person.seats.at(-1)?.endYear).toBeNull();
      expect(new Set(person.seats.map((seat) => seat.function)).size).toBe(1);
      person.seats.forEach((seat, i) => {
        expect(seat.startYear).toBeGreaterThanOrEqual(1998);
        if (seat.endYear !== null) expect(seat.endYear).toBeGreaterThan(seat.startYear);
        const previous = person.seats[i - 1];
        if (!previous) return;
        expect(seat.startYear).toBe(previous.endYear);
        expect(seat.companyId).not.toBe(previous.companyId);
        expect(LEVELS.indexOf(seat.level)).toBeGreaterThanOrEqual(LEVELS.indexOf(previous.level));
      });
    }
  });

  it("mostly move up, rarely by more than one level at a time", () => {
    const aboveDirector = firm.people.filter((person) => person.seats.at(-1)?.level !== "Director");
    const steps = aboveDirector.flatMap((person) =>
      person.seats.slice(1).map((seat, i) => LEVELS.indexOf(seat.level) - LEVELS.indexOf(person.seats[i].level)),
    );
    const rose = aboveDirector.filter((person) => person.seats.at(-1)?.level !== person.seats[0].level);
    expect(rose.length / aboveDirector.length).toBeGreaterThan(0.6);
    expect(steps.filter((step) => step > 0).length / steps.length).toBeGreaterThan(0.3);
    expect(steps.filter((step) => step > 1).length / steps.length).toBeLessThan(0.02);
  });

  it("give companies attributes that fit together", () => {
    for (const company of firm.companies) {
      expect(company.ownership === "public", `${company.id}`).toBe(company.stage === "Public");
      expect(company.ownership === "venture-backed", `${company.id}`).toBe(company.stage !== null && company.stage !== "Public");
      if (company.stage === "Seed" || company.stage === "Series A") expect(["under $10M", "$10-50M"]).toContain(company.revenue);
      if (company.ownership === "public") expect(["under $10M", "$10-50M"]).not.toContain(company.revenue);
      if (company.revenue === "over $500M") expect(["under 50", "50 to 199", "200 to 500"]).not.toContain(company.headcount);
    }
  });
});

describe("past searches", () => {
  it("place one person each, whose seats agree with the placement, and nobody twice", () => {
    const placements = firm.people.flatMap((person) =>
      person.candidacies.filter((candidacy) => candidacy.stage === "placed").map((candidacy) => ({ person, candidacy })),
    );
    expect(new Set(placements.map(({ candidacy }) => candidacy.searchId)).size).toBe(placements.length);
    expect(new Set(placements.map(({ person }) => person.id)).size).toBe(placements.length);
    expect(placements.length).toBeGreaterThan(250);
    for (const { person, candidacy } of placements) {
      const search = firm.searches[candidacy.searchId - 1];
      expect(
        person.seats.some(
          (seat) =>
            seat.companyId === search.companyId &&
            seat.startYear === search.year &&
            seat.function === search.function &&
            seat.level === search.level,
        ),
        `person ${person.id}`,
      ).toBe(true);
    }
  });

  it("approach only people who suit the search at the time and do not work for the client", () => {
    for (const person of firm.people) {
      for (const candidacy of person.candidacies) {
        expect(candidacy.reason === null, `person ${person.id}`).toBe(candidacy.stage === "placed");
        if (candidacy.stage === "placed") continue;
        const search = firm.searches[candidacy.searchId - 1];
        const held = person.seats.findLast((seat) => seat.startYear <= search.year);
        expect(held, `person ${person.id}`).toBeDefined();
        if (!held) continue;
        expect(held.function).toBe(search.function);
        expect(LEVELS.indexOf(held.level)).toBeLessThanOrEqual(LEVELS.indexOf(search.level));
        expect(LEVELS.indexOf(held.level)).toBeGreaterThanOrEqual(LEVELS.indexOf(search.level) - 2);
        expect(held.companyId).not.toBe(search.companyId);
      }
    }
  });
});

describe("planted people", () => {
  // A pipeline must not be able to tell planted people from the rest by anything visible: ids,
  // the size of their record, their titles or their past-search history.
  const planted = new Set(firm.plants.map((plant) => plant.personId));
  const groups = [firm.visible.people.filter((person) => planted.has(person.id)), firm.visible.people.filter((person) => !planted.has(person.id))];
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const compare = (measure: (person: Firm["visible"]["people"][number]) => number) => groups.map((group) => mean(group.map(measure)));

  it("are spread evenly over ids", () => {
    const [plantedIds, otherIds] = compare((person) => person.id);
    expect(Math.abs(plantedIds - otherIds) / FULL_SIZE).toBeLessThan(0.03);
  });

  it("have records of the same length and shape as everyone else", () => {
    const notes = (person: { id: number }) => firm.notePlans[person.id - 1] ?? [];
    for (const measure of [
      (person: Firm["visible"]["people"][number]) => person.workHistory.length,
      (person: Firm["visible"]["people"][number]) => notes(person).length,
      (person: Firm["visible"]["people"][number]) => notes(person).flatMap((note) => note.facts).length,
    ]) {
      const [a, b] = compare(measure);
      expect(Math.abs(a - b) / b).toBeLessThan(0.05);
    }
  });
});
