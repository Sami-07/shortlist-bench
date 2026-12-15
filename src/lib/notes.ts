import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import { answerKey, type Brief } from "./briefs";
import type { Database } from "./db";
import { FEMININE_FIRST_NAMES, RECRUITERS } from "./firm-lists";
import {
  payBandTopK,
  type Availability,
  type City,
  type JobFunction,
  type Level,
  type PayBandK,
  type Reason,
  type SearchStage,
} from "./facts";
import type { Firm } from "./firm";
import { REASON_PHRASES, STAGE_PHRASES, titleVariants } from "./firm-visible";
import type { CompanyDetail } from "./note-plan";

// A planned note fact with everything the writer needs, looked up from the hidden facts and the
// visible company names. This is all the notes model is ever told about a person.
export type FactDetail =
  // A seat is the person's job on the note's date ("now"), or a job held before it, when one note
  // tells of several past employers.
  | { kind: "seat"; company: string; function: JobFunction; level: Level; startYear: number; endYear: number | null; held: "now" | "before"; newMove: boolean }
  | { kind: "relocation"; cities: City[] }
  | { kind: "availability"; availability: Availability }
  | { kind: "pay"; fromK: PayBandK; topK: number | null }
  | { kind: "next seat"; function: JobFunction; level: Level }
  | { kind: "company"; company: string; attribute: CompanyDetail; value: string; worksThere: boolean }
  | { kind: "candidacy"; company: string; function: JobFunction; level: Level; year: number; stage: SearchStage; reason: Reason | null };

export type NoteInput = {
  seq: number;
  writtenOn: string;
  kind: "note" | "call";
  recruiter: { name: string; style: string };
  facts: FactDetail[];
};

export type NotesInput = { personId: number; name: string; pronoun: "she" | "he"; notes: NoteInput[] };

export function notesInput(firm: Firm, personId: number): NotesInput {
  const person = firm.people[personId - 1];
  const visible = firm.visible.people[personId - 1];
  const plan = firm.notePlans[personId - 1];
  if (!person || !visible || !plan) throw new Error(`Person ${personId} is not in the firm`);
  const companyName = (id: number) => {
    const company = firm.visible.companies[id - 1];
    if (!company) throw new Error(`Unknown company ${id}`);
    return company.name;
  };
  const stale = visible.workHistory.length < person.seats.length;
  const detail = (fact: (typeof plan)[number]["facts"][number], writtenOn: string): FactDetail => {
    const jobThen = person.seats.findLast((seat) => seat.startYear <= Number(writtenOn.slice(0, 4)));
    switch (fact.kind) {
      case "seat": {
        const seat = person.seats[fact.seat - 1];
        if (!seat) throw new Error(`Person ${personId} has no seat ${fact.seat}`);
        return {
          kind: "seat",
          company: companyName(seat.companyId),
          function: seat.function,
          level: seat.level,
          startYear: seat.startYear,
          endYear: seat === jobThen ? null : seat.endYear,
          held: seat === jobThen ? "now" : "before",
          newMove: stale && fact.seat === person.seats.length,
        };
      }
      case "relocation":
        return { kind: "relocation", cities: person.relocatesTo };
      case "availability":
        return { kind: "availability", availability: person.availability };
      case "pay":
        return { kind: "pay", fromK: person.payFromK, topK: payBandTopK(person.payFromK) };
      case "next seat":
        return { kind: "next seat", ...person.wantsNext };
      case "company": {
        const value = firm.companies[fact.companyId - 1]?.[fact.attribute];
        if (!value) throw new Error(`Company ${fact.companyId} has no ${fact.attribute}`);
        return { kind: "company", company: companyName(fact.companyId), attribute: fact.attribute, value, worksThere: jobThen?.companyId === fact.companyId };
      }
      case "candidacy": {
        const search = firm.searches.find((entry) => entry.id === fact.searchId);
        const candidacy = person.candidacies.find((entry) => entry.searchId === fact.searchId);
        if (!search || !candidacy) throw new Error(`Person ${personId} has no candidacy in search ${fact.searchId}`);
        return {
          kind: "candidacy",
          company: companyName(search.companyId),
          function: search.function,
          level: search.level,
          year: search.year,
          stage: candidacy.stage,
          reason: candidacy.reason,
        };
      }
    }
  };
  const recruiter = (index: number) => {
    const found = RECRUITERS[index];
    if (!found) throw new Error(`Unknown recruiter ${index}`);
    return { name: found.name, style: found.style };
  };
  const firstName = visible.name.split(" ")[0] ?? "";
  return {
    personId,
    name: visible.name,
    pronoun: FEMININE_FIRST_NAMES.includes(firstName) ? "she" : "he",
    notes: plan.map((note) => ({
      seq: note.seq,
      writtenOn: note.writtenOn,
      kind: note.kind,
      recruiter: recruiter(note.recruiter),
      facts: note.facts.map((fact) => detail(fact, note.writtenOn)),
    })),
  };
}

// Other names a note may use for a relocation city. Each points to one city of the firm's list
// and no other, so "happy to move to the UK" still means London.
export const CITY_ALIASES: Record<City, string[]> = {
  "San Francisco": ["SF", "the Bay Area"],
  "New York": ["NYC", "New York City"],
  Boston: [],
  Austin: ["Texas"],
  Seattle: [],
  Chicago: [],
  Denver: ["Colorado"],
  "Los Angeles": ["LA"],
  Atlanta: [],
  Toronto: ["Canada"],
  London: ["the UK", "England"],
  Berlin: ["Germany"],
  Amsterdam: ["the Netherlands"],
  Paris: ["France"],
  Dublin: ["Ireland"],
  "Tel Aviv": ["Israel"],
  Singapore: [],
};

const REASON_TEXT: Record<Reason, string> = {
  compensation: "of compensation",
  location: "the location did not work",
  timing: "of timing",
  "client chose someone else": "the client chose someone else",
  "candidate withdrew": "they withdrew",
};

const STAGE_NAMES: Record<SearchStage, string> = {
  contacted: "being contacted",
  screened: "a screening call",
  interviewed: "interviews with the client",
  shortlisted: "the shortlist",
  finalist: "the final round",
  placed: "being placed",
};

const STAGE_WORDS: Record<CompanyDetail, (value: string) => string> = {
  stage: (value) =>
    value === "Public" ? '"publicly listed"' : value === "Series D+" ? '"Series D+" or "Series D or later"' : value === "Seed" ? '"Seed" or "seed-stage"' : `"${value}"`,
  ownership: (value) =>
    ({
      "venture-backed": '"venture-backed" or "VC-backed"',
      "private-equity-backed": '"PE-backed" or "private-equity-backed"',
      public: '"publicly traded"',
      bootstrapped: '"bootstrapped"',
    })[value] ?? `"${value}"`,
  revenue: (value) =>
    value.startsWith("under") || value.startsWith("over") ? `"${value} in revenue"` : `"${value} in revenue" or "revenue of ${value}"`,
};

const quoteList = (items: readonly string[]) => items.map((item) => `"${item}"`).join(", ");
const titleOf = (jobFunction: JobFunction, level: Level) => titleVariants(jobFunction, level)[0] ?? `${level} ${jobFunction}`;
const money = (k: number) => `$${k}k`;

// The fact in plain words, as the owner reads it beside the note.
export function describeFact(fact: FactDetail, pronoun: "she" | "he"): string {
  const they = pronoun === "she" ? "She" : "He";
  switch (fact.kind) {
    case "seat":
      if (fact.held === "before") {
        return `${they} was ${titleOf(fact.function, fact.level)} at ${fact.company}, from ${fact.startYear} to ${fact.endYear ?? "now"}.`;
      }
      return `${they} ${fact.newMove ? "has moved to a new job:" : "is"} ${titleOf(fact.function, fact.level)} at ${fact.company}, since ${fact.startYear}.`;
    case "relocation":
      return `${they} would relocate to ${fact.cities.join(" or ")}.`;
    case "availability":
      return {
        settled: `${they} is settled and not looking.`,
        open: `${they} is open to the right role but not job hunting.`,
        "actively looking": `${they} is actively looking for a new job.`,
      }[fact.availability];
    case "pay":
      return fact.topK === null
        ? `${they} expects pay of ${money(fact.fromK)} or more.`
        : `${they} expects pay of at least ${money(fact.fromK)} and under ${money(fact.topK)}.`;
    case "next seat":
      return `${they} wants a ${titleOf(fact.function, fact.level)} role next.`;
    case "company": {
      const company = `${fact.company}, where ${pronoun} ${fact.worksThere ? "works" : "worked before"},`;
      return {
        stage: `${company} has the funding stage ${fact.value}.`,
        ownership: `${company} is ${fact.value}.`,
        revenue: `${company} has revenue of ${fact.value}.`,
      }[fact.attribute];
    }
    case "candidacy": {
      const search = `In our ${fact.year} search for a ${titleOf(fact.function, fact.level)} at ${fact.company},`;
      if (fact.reason === null) return `${search} we placed ${pronoun === "she" ? "her" : "him"}.`;
      return `${search} ${pronoun} got as far as ${STAGE_NAMES[fact.stage]} and was not placed because ${REASON_TEXT[fact.reason]}.`;
    }
  }
}

// The fact as the writer gets it: the data, then the words that must carry it, so the fact
// survives loose writing exactly. Kept as data rather than sentences, so it is not copied as is.
function writerFact(fact: FactDetail, pronoun: "she" | "he"): string {
  const them = pronoun === "she" ? "her" : "him";
  const titles = (jobFunction: JobFunction, level: Level) => titleVariants(jobFunction, level).map((title) => `"${title}"`).join(" or ");
  switch (fact.kind) {
    case "seat":
      if (fact.held === "before") {
        return `Earlier job: ${titles(fact.function, fact.level)} at "${fact.company}", from ${fact.startYear} to ${fact.endYear}. Give the title, the company and both years.`;
      }
      return fact.newMove
        ? `New job, a move ${pronoun} has just made: ${titles(fact.function, fact.level)} at "${fact.company}", started ${fact.startYear}. Say ${pronoun} has moved there, with the title, the company and the year.`
        : `Job on this date: ${titles(fact.function, fact.level)} at "${fact.company}", since ${fact.startYear}. Give the title, the company and the year.`;
    case "relocation": {
      const places = fact.cities.map((city) => [city, ...CITY_ALIASES[city]].map((name) => `"${name}"`).join(" or "));
      return `Would relocate to: ${places.join("; and to ")}. Name ${fact.cities.length > 1 ? "each place" : "it"} as somewhere ${pronoun} would move to, with a personal reason if you like, not tied to job hunting.`;
    }
    case "availability":
      return {
        settled: `Job search: settled, not looking. Say it plainly, e.g. "not looking" or "happy where ${pronoun} is".`,
        open: `Job search: open to the right role, not job hunting. Use the word "open", e.g. "open to a chat if the right thing comes up". Do not say "looking".`,
        "actively looking": `Job search: actively looking. Use the words "actively looking" or "actively interviewing".`,
      }[fact.availability];
    case "pay": {
      if (fact.topK === null) return `Pay expected: ${money(fact.fromK)} or more. Write one figure of at least ${money(fact.fromK)}, e.g. "${money(fact.fromK + 50)}", as what ${pronoun} expects.`;
      const example = Math.round((fact.fromK + fact.topK) / 2 / 5) * 5;
      return `Pay expected: ${money(fact.fromK)} to ${money(fact.topK - 5)}. Write one figure or a range inside that, e.g. "${money(example)}", as what ${pronoun} expects or asks for. Never ${money(fact.topK)} or more, never under ${money(fact.fromK)}.`;
    }
    case "next seat":
      return `Role wanted next: ${titles(fact.function, fact.level)}. Name it with one of those titles.`;
    case "company":
      return `Company detail: "${fact.company}" (where ${pronoun} ${fact.worksThere ? "works" : "worked before"}) is ${fact.value}${fact.attribute === "revenue" ? " in revenue" : ""}. Write the company's full name with ${STAGE_WORDS[fact.attribute](fact.value)}.`;
    case "candidacy": {
      const outcome =
        fact.reason === null
          ? `we placed ${them}: use the word "placed"`
          : `not placed because ${REASON_TEXT[fact.reason]}: say ${pronoun} was not placed, with ${quoteList(REASON_PHRASES[fact.reason].filter((phrase) => phrase !== "wouldn't relocate")).replaceAll(", ", " or ")}`;
      return (
        `Past search with our firm, in ${fact.year}: the ${titles(fact.function, fact.level)} search for our client "${fact.company}". ` +
        (fact.reason === null ? "" : `${pronoun === "she" ? "She" : "He"} got as far as ${STAGE_NAMES[fact.stage]}: use ${quoteList(STAGE_PHRASES[fact.stage]).replaceAll(", ", " or ")}, and mention no later stage. `) +
        `Outcome: ${outcome}.`
      );
    }
  }
}

const SYSTEM_PROMPT = `You write the CRM notes of a fictional executive search firm. Every person and company is invented.

You are given one person and the notes to write about them. Each note has a date, a kind (a recruiter's own note, or the recruiter's summary of a phone call with the person), the recruiter who wrote it with their writing style, and the facts it must carry.

Reply with json only: one object with a key per note, named by its seq, in the order given, and nothing else:
{"note_1": "...", "note_2": "..."}

How to write each note:
- 50 to 120 words. Never under 40 or over 150. Terse styles reach 50 words too: add colour, never more facts.
- Write it as that recruiter, in their style. The recruiters must sound clearly different from each other.
- Put each fact in the recruiter's own words, inside natural sentences, using the required words. Never copy the instructions.
- Write it as of its date: describe things as they stood that day and never mention anything that happened later. Do not write the date itself.
- Use the person's first name or pronouns; the full name at most once.
- Colour and small talk are welcome: how the call went, their manner, family, pets, hobbies, food, the weather, a joke. Keep them free of every fact kind listed under "Never add".
- Typos, abbreviations and half sentences are fine where the style calls for them, but never in names, titles, numbers or the words that carry a fact. Never abbreviate a title or a company name. Names of people and companies, and titles, keep their capital letters even in a lowercase style.

Carry every fact given for a note, so that someone reading that note alone could recover it exactly. Each note carries only its own facts: a fact given for another note of the same person must not appear in it, nor be denied or hinted at. Company names are always written in full, exactly as given.

Never add a fact of these kinds unless that note's facts give it, not even as a hint, a guess, an inference or a denial:
- any job, title, level, function or promotion, past or present, including the person's current job and employer, and whether a move was a step up
- any company name, or anything about a company: industry, product, funding stage, investors, ownership, revenue, size, headcount, offices or headquarters. Do not infer one from another, such as calling a company small because of its revenue
- any year, month, date, season or length of time, such as "three years in", "next quarter", "a 15-minute call" or "for a while now"
- any place: city, country, region, neighbourhood, where they live, travel or come from
- relocation, or being willing or unwilling to move
- pay, salary, bonus, equity or any amount of money
- whether they are looking for a job, open to one, settled, or interviewing anywhere
- what role they want next, their ambitions or career plans
- searches, interviews, shortlists, offers, placements, rejections or withdrawals, with our firm or anyone else
- any other number

Keep the words "open", "actively", "looking", "settled", "relocate" and "move" for the facts that need them. Never use them in colour: not "an open conversation", "open about it", "looking well" or "settled in".`;

export function notesPrompt(input: NotesInput): { system: string; user: string } {
  const first = input.name.split(" ")[0] ?? input.name;
  const pronouns = input.pronoun === "she" ? "she/her" : "he/him";
  const notes = input.notes.map((note) => {
    const kind = note.kind === "call" ? `the recruiter's summary of a phone call with ${first}` : "the recruiter's own note";
    const facts =
      note.facts.length === 0
        ? ["- None. Write colour only."]
        : note.facts.map((fact) => `- ${writerFact(fact, input.pronoun)}`);
    return [
      `Note seq ${note.seq}`,
      `Date: ${note.writtenOn}`,
      `Kind: ${kind}`,
      `Recruiter: ${note.recruiter.name}. Style: ${note.recruiter.style}.`,
      "Length: 50 to 120 words, whatever the style.",
      "Facts this note must carry, and no others:",
      ...facts,
    ].join("\n");
  });
  const user = [
    `Person: ${input.name} (${pronouns}), first name ${first}.`,
    `Write ${input.notes.length} notes.`,
    ...notes,
  ].join("\n\n");
  return { system: SYSTEM_PROMPT, user };
}

// Identifies the prompt's wording, so notes written with an older prompt can be found and
// rewritten on purpose. It changes whenever the instructions or the way facts are put change.
export const PROMPT_VERSION = createHash("sha256")
  .update(SYSTEM_PROMPT)
  .update(
    notesPrompt({
      personId: 0,
      name: "Example Person",
      pronoun: "she",
      notes: [
        {
          seq: 1,
          writtenOn: "2020-01-01",
          kind: "call",
          recruiter: { name: "Example", style: "example" },
          facts: [
            { kind: "seat", company: "Example Labs", function: "Sales", level: "VP", startYear: 2019, endYear: null, held: "now", newMove: true },
            { kind: "seat", company: "Example Labs", function: "Sales", level: "VP", startYear: 2015, endYear: 2018, held: "before", newMove: false },
            { kind: "relocation", cities: ["London"] },
            ...(["settled", "open", "actively looking"] as const).map((availability) => ({ kind: "availability" as const, availability })),
            { kind: "pay", fromK: 250, topK: 300 },
            { kind: "pay", fromK: 650, topK: null },
            { kind: "next seat", function: "Sales", level: "C-level" },
            ...(["stage", "ownership", "revenue"] as const).map((attribute) => ({ kind: "company" as const, company: "Example Labs", attribute, value: "x", worksThere: true })),
            { kind: "company", company: "Example Labs", attribute: "stage", value: "x", worksThere: false },
            { kind: "candidacy", company: "Example Labs", function: "Sales", level: "VP", year: 2019, stage: "finalist", reason: "timing" },
            { kind: "candidacy", company: "Example Labs", function: "Sales", level: "VP", year: 2019, stage: "placed", reason: null },
          ],
        },
      ],
    }).user,
  )
  .digest("hex")
  .slice(0, 12);

export type WrittenNote = { seq: number; text: string };

// A person's note chunks. Each note is stored once, as its chunk: a context line (person, current
// title, kind, date) and then the note, so a note that only says "she" still matches searches
// for the person.
export function noteChunks(firm: Firm, personId: number, notes: WrittenNote[]) {
  const person = firm.visible.people[personId - 1];
  const plan = firm.notePlans[personId - 1];
  if (!person || !plan) throw new Error(`Person ${personId} is not in the firm`);
  const title = person.workHistory.at(-1)?.title ?? "";
  return notes.map((note) => {
    const planned = plan.find((entry) => entry.seq === note.seq);
    if (!planned) throw new Error(`Person ${personId} has no planned note ${note.seq}`);
    const kind = planned.kind === "call" ? "call summary" : "note";
    return {
      person_id: personId,
      kind: "note" as const,
      note_seq: note.seq,
      body: `${person.name} · ${title} · ${kind} · ${planned.writtenOn}\n${note.text}`,
    };
  });
}

// Replaces a person's note chunks with these notes, and touches no one else's.
export async function saveNotes(db: Kysely<Database>, firm: Firm, personId: number, notes: WrittenNote[]): Promise<void> {
  const rows = noteChunks(firm, personId, notes);
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom("visible.chunk").where("person_id", "=", personId).where("kind", "=", "note").execute();
    if (rows.length > 0) await trx.insertInto("visible.chunk").values(rows).execute();
  });
}

const SAMPLE_SIZE = 200;
const SAMPLE_MATCHES = 6;
const SAMPLE_NEAR_MISSES = 4;

// The people whose notes are written first and read by the owner. People 1 to 200 hold almost no
// matches for the dev briefs, so the sample takes, for each dev brief in order, the 6 lowest-id
// people in its answer key and its 4 lowest-id planted near-misses, each breaking a different
// condition where it can, then the lowest unused ids up to 200. It needs the full firm, whose
// plants are known only in memory. Nothing in the database records who was chosen or why.
export function notesSample(firm: Firm, briefs: Brief[]): number[] {
  const chosen = new Set<number>();
  for (const brief of briefs.filter((entry) => entry.set === "dev")) {
    for (const id of answerKey(brief.rule, firm).filter((id) => !chosen.has(id)).slice(0, SAMPLE_MATCHES)) chosen.add(id);
    const nearMisses = firm.plants
      .filter((plant) => plant.briefId === brief.id && plant.broken !== null && !chosen.has(plant.personId))
      .sort((a, b) => a.personId - b.personId);
    const firstOfEach = nearMisses.filter((plant, i) => nearMisses.findIndex((other) => other.broken === plant.broken) === i);
    const rest = nearMisses.filter((plant) => !firstOfEach.includes(plant));
    for (const plant of [...firstOfEach, ...rest].slice(0, SAMPLE_NEAR_MISSES)) chosen.add(plant.personId);
  }
  for (let id = 1; chosen.size < SAMPLE_SIZE && id <= firm.people.length; id++) chosen.add(id);
  return [...chosen];
}
