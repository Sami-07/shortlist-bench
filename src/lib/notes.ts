import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import { answerKey, type Brief } from "./briefs";
import type { Database } from "./db";
import { FEMININE_FIRST_NAMES, RECRUITERS } from "./firm-lists";
import {
  CITIES,
  LEVELS,
  OWNERSHIPS,
  payBandTopK,
  REASONS,
  REVENUE_BANDS,
  SEARCH_STAGES,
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
import { factCode, type CompanyDetail } from "./note-plan";
import { randomFor, shuffle, type Random } from "./random";

// A planned note fact with everything the writer needs, looked up from the hidden facts and the
// visible company names. This is all the notes model is ever told about a person.
export type FactData =
  // A seat is the person's job on the note's date ("now"), or a job held before it, when one note
  // tells of several past employers.
  | { kind: "seat"; company: string; function: JobFunction; level: Level; startYear: number; endYear: number | null; held: "now" | "before"; newMove: boolean }
  | { kind: "relocation"; cities: City[] }
  | { kind: "availability"; availability: Availability }
  | { kind: "pay"; fromK: PayBandK; topK: number | null }
  | { kind: "next seat"; function: JobFunction; level: Level }
  | { kind: "company"; company: string; attribute: CompanyDetail; value: string; worksThere: boolean }
  | { kind: "candidacy"; company: string; function: JobFunction; level: Level; year: number; stage: SearchStage; reason: Reason | null };

// A fact and how the note puts it: plainly, in the words a search would use, or in other words
// that a careful reader still takes in exactly one way. `how` is the writer's instruction.
export type FactDetail = FactData & { say: "plain" | "indirect"; how: string };

export type NoteInput = {
  seq: number;
  writtenOn: string;
  kind: "note" | "call";
  recruiter: { name: string; style: string };
  facts: FactDetail[];
  // The one personal topic the note may chat about, or null for none.
  smallTalk: string | null;
  // How the person came across, so impressions differ from note to note.
  manner: string;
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
  const detail = (fact: (typeof plan)[number]["facts"][number], writtenOn: string): FactData => {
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
  // A person's notes never share a topic.
  const topics: (string | null)[] = [...SMALL_TALK];
  shuffle(randomFor(firm.seed, "person", personId, "note-small-talk"), topics);
  return {
    personId,
    name: visible.name,
    pronoun: FEMININE_FIRST_NAMES.includes(firstName) ? "she" : "he",
    notes: plan.map((note) => ({
      seq: note.seq,
      writtenOn: note.writtenOn,
      kind: note.kind,
      recruiter: recruiter(note.recruiter),
      facts: note.facts.map((fact) => {
        const data = detail(fact, note.writtenOn);
        return { ...data, ...wording(randomFor(firm.seed, "person", personId, "note-wording", factCode(fact)), data) };
      }),
      smallTalk: randomFor(firm.seed, "person", personId, "note-small-talk", note.seq).chance(NO_SMALL_TALK_SHARE) ? null : (topics[note.seq - 1] ?? null),
      manner: randomFor(firm.seed, "person", personId, "note-manner", note.seq).pick(MANNERS),
    })),
  };
}

// Other ways a note may name a relocation city: a well-known part of it, a nickname, or its
// country or state when no other city of the list is there. Each points to one city of the list
// and no other, so "happy to move to the UK, sister lives in Hackney" still means London.
export const CITY_POINTERS: Record<City, string[]> = {
  "San Francisco": ["Haight-Ashbury", "Pacific Heights", "the Bay Area"],
  "New York": ["Brooklyn", "Manhattan", "the Big Apple"],
  Boston: ["Back Bay", "Beacon Hill", "Beantown", "Massachusetts"],
  Austin: ["South Congress", "Zilker Park", "Texas"],
  Seattle: ["Ballard", "the Emerald City", "Washington State"],
  Chicago: ["Wicker Park", "Lincoln Park", "the Windy City", "Illinois"],
  Denver: ["LoDo", "Cherry Creek", "the Mile High City", "Colorado"],
  "Los Angeles": ["Silver Lake", "Santa Monica", "Hollywood"],
  Atlanta: ["Buckhead", "Inman Park", "Hotlanta"],
  Toronto: ["Leslieville", "the Distillery District", "Canada"],
  London: ["Hackney", "Islington", "the UK"],
  Berlin: ["Kreuzberg", "Prenzlauer Berg", "Germany"],
  Amsterdam: ["the Jordaan", "De Pijp", "the Netherlands"],
  Paris: ["the Marais", "Montmartre", "France"],
  Dublin: ["Rathmines", "Ballsbridge", "Ireland"],
  "Tel Aviv": ["Jaffa", "Neve Tzedek", "Israel"],
  Singapore: ["Tiong Bahru", "Marina Bay", "the Lion City"],
};
const REGIONS = new Set(["Massachusetts", "Texas", "Washington State", "Illinois", "Colorado", "Canada", "the UK", "Germany", "the Netherlands", "France", "Ireland", "Israel"]);
const NICKNAMES = new Set(["the Bay Area", "the Big Apple", "Beantown", "the Emerald City", "the Windy City", "the Mile High City", "Hollywood", "Hotlanta", "the Lion City"]);

// Small talk is planned per note, so no subject runs through the set. None of these touch a
// place, a date, work, money or a move.
export const SMALL_TALK = [
  "baking sourdough", "road cycling", "a chess habit", "a cat with strong opinions", "a rescue dog", "growing tomatoes",
  "coaching a children's football team", "home espresso gear", "woodworking", "birdwatching", "singing in a choir",
  "indoor climbing", "a podcast they recommended", "a pottery class", "a jazz record collection", "board games",
  "fantasy football", "learning the cello", "restoring an old motorbike", "crossword puzzles", "watercolour painting",
  "a novel they are halfway through", "a cold they were getting over", "loose-leaf tea", "tennis", "golf", "trail running",
  "home-brewed beer", "cooking curries from scratch", "film photography", "old black-and-white films", "keeping bees",
  "backyard chickens", "building Lego with their kids", "karaoke", "a poker night with friends", "knitting", "fly fishing",
  "a bad video-call connection", "a toddler interrupting the call", "swimming laps", "a mechanical keyboard",
  "fermenting kimchi", "a sci-fi series they are watching", "rowing", "jigsaw puzzles", "stand-up comedy", "a vegetable patch",
] as const;
const NO_SMALL_TALK_SHARE = 0.2;
export const MANNERS = [
  "dry, deadpan humour", "very precise with words", "warm and easy to talk to", "a fast talker with lots of energy",
  "guarded at first, then opened up", "thoughtful, with long pauses before answering", "blunt and direct", "self-deprecating",
  "polished and a little formal", "curious about everything", "calm and measured", "intense and very focused", "softly spoken",
  "upbeat and quick-witted", "analytical, thinks in frameworks", "modest about their own work", "confident without being pushy",
  "a good listener", "very organised", "relaxed and chatty", "sharp and a little impatient", "earnest", "wry",
] as const;

const PLAIN_SHARE = 1 / 3;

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

// Other words for a past-search stage or reason. Each names one stage: a stage is the furthest
// the person got, so the words also say they went no further.
const STAGE_INDIRECT: Record<SearchStage, string[]> = {
  contacted: ["we approached them, but it never went past that first approach", "we sent a first message and it went no further"],
  screened: ["they had a first call with us but never met the client", "we spoke to them ourselves, and it stopped before the client met them"],
  interviewed: ["they met the client for interviews but did not make the shortlist", "they sat the client's interviews and went no further"],
  shortlisted: ["after interviews the client kept them on its short list, but they did not reach the final round", "they made the client's short list, and no further"],
  finalist: ["they got down to the last two", "they were one of the last candidates standing at the very end"],
  placed: ["we put them in that seat and they took the job", "they took the job through us"],
};
const REASON_INDIRECT: Record<Reason, string[]> = {
  compensation: ["the money did not work", "they wanted more than the client would pay"],
  location: ["where the job was based did not work for them", "the job's location was the sticking point"],
  timing: ["it came at the wrong moment for them", "the timing was off for them"],
  "client chose someone else": ["the client went another way", "the client picked another candidate"],
  "candidate withdrew": ["they pulled themselves out of the process", "they stepped away from the process themselves"],
};

const DETAIL_WORDS: Record<string, string> = {
  Public: '"publicly listed"',
  "Series D+": '"Series D+" or "Series D or later"',
  Seed: '"Seed" or "seed-stage"',
  "venture-backed": '"venture-backed" or "VC-backed"',
  "private-equity-backed": '"PE-backed" or "private-equity-backed"',
  public: '"publicly traded"',
  bootstrapped: '"bootstrapped"',
};
const DETAIL_INDIRECT: Record<string, string> = {
  Seed: "it has raised only seed money",
  "Series A": 'it has raised its A round (say "A round")',
  "Series B": 'it has raised its B round (say "B round")',
  "Series C": 'it has raised its C round (say "C round")',
  "Series D+": "it is late-stage, on its D round or later",
  Public: "its shares trade on the stock market",
  "venture-backed": "venture capital investors fund it",
  "private-equity-backed": "a private equity firm owns it, such as a buyout fund",
  public: "its shares trade on the stock market",
  bootstrapped: "it has never taken outside money",
  "under $10M": "its sales are not yet ten million dollars a year",
  "$10-50M": "it does between ten and fifty million dollars a year in sales",
  "$50-100M": "it does between fifty and a hundred million dollars a year in sales",
  "$100-500M": "it does between a hundred and five hundred million dollars a year in sales",
  "over $500M": "it does more than half a billion dollars a year in sales",
};

const titleOf = (jobFunction: JobFunction, level: Level) => titleVariants(jobFunction, level)[0] ?? `${level} ${jobFunction}`;
const money = (k: number) => `$${k}k`;
const quoted = (items: readonly string[]) => items.map((item) => `"${item}"`).join(" or ");

// Every way a fact may be put: the plain way first, then the others. Each is an instruction to
// the writer, on top of the fact's data, that says what to convey rather than giving a sentence
// to copy. A pay fact is stated as one figure inside its band, `payK`.
function waysToSay(fact: FactData, payK: number): { plain: string; indirect: string[] } {
  const own = "Use your own words.";
  switch (fact.kind) {
    case "seat": {
      const job = `${titleOf(fact.function, fact.level)} (or another title from the list) at ${fact.company}`;
      if (fact.held === "before") {
        return {
          plain: `Say plainly the person was ${job}, from ${fact.startYear} to ${fact.endYear}.`,
          indirect: [
            `Tell it as an earlier chapter of the person's career, with the title, the company and both years. ${own}`,
            `Bring it up in passing while on another subject, with the title, the company and both years. ${own}`,
          ],
        };
      }
      if (fact.newMove) {
        return {
          plain: `Say plainly the person has moved to ${fact.company}, as ${titleOf(fact.function, fact.level)}, starting in ${fact.startYear}.`,
          indirect: [
            `Convey the job change without the word "moved": the person is now ${job}, since ${fact.startYear}. ${own}`,
            `Convey that ${fact.company} hired the person away, as ${titleOf(fact.function, fact.level)}, in ${fact.startYear}. ${own}`,
            `Give it as news the person shared: the new job, ${job}, since ${fact.startYear}. ${own}`,
          ],
        };
      }
      return {
        plain: `Say plainly the person is ${job}, since ${fact.startYear}.`,
        indirect: [
          `Lead with when the person joined ${fact.company} (${fact.startYear}), then the title. ${own}`,
          `Bring the job up in passing while on another subject, with the title, the company and the year. ${own}`,
        ],
      };
    }
    case "relocation":
      return { plain: `Name each city and say plainly the person would relocate there.`, indirect: fact.cities.flatMap(cityWays) };
    case "availability": {
      const avoid = {
        settled: 'Do not use "settled", "looking" or "open".',
        open: 'Do not use "open", "looking" or "actively".',
        "actively looking": 'Do not use "actively", "looking" or "open".',
      }[fact.availability];
      return {
        settled: {
          plain: `Say plainly the person is settled and not looking.`,
          indirect: [
            `Convey that the person is not going anywhere. ${avoid} ${own}`,
            `Convey that the person has no plans to leave the current job and would turn down any approach for now. ${avoid} ${own}`,
            `Convey that the person is too happy in the current job to think about leaving. ${avoid} ${own}`,
          ],
        },
        open: {
          plain: `Say plainly the person is open to the right role, and is not job hunting.`,
          indirect: [
            `Convey that the person would take a call if the right thing came up, but is not hunting. ${avoid} ${own}`,
            `Convey that the person would listen to something exceptional, but is not chasing anything. ${avoid} ${own}`,
            `Convey that the person is content, but would hear us out for a really good fit, and is not hunting. ${avoid} ${own}`,
          ],
        },
        "actively looking": {
          plain: `Say plainly the person is actively looking.`,
          indirect: [
            `Convey that the person is already interviewing with other companies. ${avoid} ${own}`,
            `Convey that the person has told their boss they are leaving and wants the next job lined up. ${avoid} ${own}`,
            `Convey that the person wants out now and is chasing new roles hard. ${avoid} ${own}`,
          ],
        },
      }[fact.availability];
    }
    case "pay":
      return {
        plain: `Give the person's expected pay as exactly ${money(payK)}, written with "$" and "k", never "around" or "about" it.`,
        indirect: [
          `Give the person's number exactly, the way people say it aloud, in words, without "$", "k" or "thousand": "${spokenThousands(payK)}".`,
          `Give the person's number as just "${payK}", without "$", "k" or "thousand", never "around" or "about" it.`,
        ],
      };
    case "next seat": {
      const area = fact.function === "Customer Success" ? "customer success" : fact.function.toLowerCase();
      const indirect: Record<Level, string[]> = {
        "C-level": [
          `Without writing the title or its letters, convey that the person wants the top ${area} job, the one reporting to the CEO. ${own}`,
          `Without writing the title or its letters, convey that the person wants to be the one in charge of all of ${area} at a company, its chief. ${own}`,
        ],
        SVP: [
          `Without writing the title, convey that the person's next step is up to senior vice president, in ${area}. ${own}`,
          `Without writing the title, convey that the person wants to lead ${area} next as a senior vice president. ${own}`,
        ],
        VP: [
          `Without writing the title, convey that the person wants to make vice president next, in ${area}. ${own}`,
          `Without writing the title, convey that the person wants to run ${area} next as a vice president. ${own}`,
        ],
        "Senior Director": [
          `Without writing the title, convey that the person's next step is to senior director, in ${area}. ${own}`,
          `Without writing the title, convey that the person wants to lead ${area} next as a senior director. ${own}`,
        ],
        Director: [
          `Without writing the title, convey that the person wants a first director title next, in ${area}. ${own}`,
          `Without writing the title, convey that the person wants to run a ${area} team next as its director, their first director role. ${own}`,
        ],
      };
      return { plain: `Say plainly the person wants this role next, named with one of the titles listed.`, indirect: indirect[fact.level] };
    }
    case "company": {
      const words = DETAIL_WORDS[fact.value] ?? (fact.attribute === "revenue" ? `"${fact.value} in revenue"` : `"${fact.value}"`);
      return {
        plain: `Write the company's full name with ${words}.`,
        indirect: [`Write the company's full name and convey that ${DETAIL_INDIRECT[fact.value] ?? fact.value}. ${own}`],
      };
    }
    case "candidacy": {
      const keep = "Keep the role's title, our client's full name and the year.";
      if (fact.reason === null) {
        return {
          plain: `Say plainly we placed the person in that role. ${keep}`,
          indirect: STAGE_INDIRECT.placed.map((stage) => `Convey that ${stage}, without the word "placed". ${keep} ${own}`),
        };
      }
      const why = fact.reason;
      const reasonWords = quoted(REASON_PHRASES[why].filter((phrase) => phrase !== "wouldn't relocate"));
      return {
        plain: `Say plainly how far the person got, with ${quoted(STAGE_PHRASES[fact.stage])}, and that the person was not placed, with ${reasonWords}. Mention no later stage. ${keep}`,
        indirect: STAGE_INDIRECT[fact.stage].flatMap((stage) =>
          REASON_INDIRECT[why].map(
            (reason) => `Convey that ${stage}, and that ${reason}. Do not write "not placed" or the stage's own name. ${keep} ${own}`,
          ),
        ),
      };
    }
  }
}

// Who the person has in a city, for pointing at it through a part of it.
const RELATIONS = ["sister", "brother", "parents", "partner's family", "oldest friend", "in-laws", "grown-up daughter", "cousins"];

function cityWays(city: City): string[] {
  const avoid = `Do not write "${city}" or the word "relocate".`;
  const parts = CITY_POINTERS[city].filter((pointer) => !REGIONS.has(pointer) && !NICKNAMES.has(pointer));
  const region = CITY_POINTERS[city].find((pointer) => REGIONS.has(pointer));
  const nickname = CITY_POINTERS[city].find((pointer) => NICKNAMES.has(pointer));
  return [
    `Name ${city}, without the word "relocate": convey that the person would happily make the move there. Use your own words.`,
    ...parts.flatMap((part) =>
      RELATIONS.map(
        (relation) =>
          `${avoid} Point to it through ${part}: the person's ${relation} lives in ${part}, and the person would move ${region ? `to ${region} ` : ""}to be near them. Write "${part}" exactly. Use your own words.`,
      ),
    ),
    ...(nickname ? [`${avoid} Call it "${nickname}", and convey that the person would move there. Use your own words.`] : []),
  ];
}

const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TENS = ["", "ten", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
// 275 as "two-seventy-five", 280 as "two-eighty", 300 as "three hundred".
function spokenThousands(k: number): string {
  const hundreds = ONES[Math.floor(k / 100)] ?? "";
  const rest = k % 100;
  if (rest === 0) return `${hundreds} hundred`;
  const tens = TENS[Math.floor(rest / 10)] ?? "";
  const ones = ONES[rest % 10] ?? "";
  if (rest < 10) return `${hundreds} hundred and ${ones}`;
  if (rest === 15) return `${hundreds}-fifteen`;
  return `${hundreds}-${tens}${ones ? `-${ones}` : ""}`;
}

// Decides how one fact is put. About a third are said plainly; the rest take one of the other
// ways, drawn from the fact's own random stream so the choice never moves.
function wording(random: Random, fact: FactData): { say: "plain" | "indirect"; how: string } {
  // Pay is given as one figure on a $5k step inside its band; the open top band gets one up to
  // $100k above its floor.
  const payK = fact.kind === "pay" ? fact.fromK + 5 * random.int(0, ((fact.topK ?? fact.fromK + 105) - 5 - fact.fromK) / 5) : 0;
  const ways = waysToSay(fact, payK);
  if (random.chance(PLAIN_SHARE)) return { say: "plain", how: ways.plain };
  if (fact.kind === "relocation" && fact.cities.length > 1) {
    return { say: "indirect", how: fact.cities.map((city) => `For ${city}: ${random.pick(cityWays(city))}`).join(" ") };
  }
  return { say: "indirect", how: random.pick(ways.indirect) };
}

// The fact in plain words, as the owner reads it beside the note.
export function describeFact(fact: FactData, pronoun: "she" | "he"): string {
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

// The fact as data, for the writer. How to word it follows on the same line.
function factData(fact: FactData): string {
  const titles = (jobFunction: JobFunction, level: Level) => quoted(titleVariants(jobFunction, level));
  switch (fact.kind) {
    case "seat":
      if (fact.held === "before") return `Earlier job: ${titles(fact.function, fact.level)} at "${fact.company}", from ${fact.startYear} to ${fact.endYear}.`;
      return fact.newMove
        ? `New job: ${titles(fact.function, fact.level)} at "${fact.company}", started ${fact.startYear}.`
        : `Job on this date: ${titles(fact.function, fact.level)} at "${fact.company}", since ${fact.startYear}.`;
    case "relocation":
      return `Would relocate to: ${fact.cities.join("; and to ")}.`;
    case "availability":
      return {
        settled: "Job search: settled, not looking.",
        open: "Job search: open to the right role, not job hunting.",
        "actively looking": "Job search: actively looking.",
      }[fact.availability];
    case "pay":
      return "Expected pay.";
    case "next seat":
      return `Role wanted next: ${titles(fact.function, fact.level)}.`;
    case "company":
      return `Company detail: "${fact.company}" (where the person ${fact.worksThere ? "works" : "worked before"}) is ${fact.value}${fact.attribute === "revenue" ? " in revenue" : ""}.`;
    case "candidacy":
      return (
        `Past search with our firm, in ${fact.year}: the ${titles(fact.function, fact.level)} search for our client "${fact.company}". ` +
        (fact.reason === null ? "Outcome: placed by us." : `Furthest stage: ${STAGE_NAMES[fact.stage]}. Outcome: not placed, because ${REASON_TEXT[fact.reason]}.`)
      );
  }
}

const SYSTEM_PROMPT = `You write the CRM notes of a fictional executive search firm. Every person and company is invented.

You are given one person and the notes to write about them. Each note has a date, a kind (a recruiter's own note, or the recruiter's summary of a phone call with the person), the recruiter who wrote it with their writing style, how the person came across, the one small-talk topic it may use, and the facts it must carry, each with how to word it.

Reply with json only: one object with a key per note, named by its seq, in the order given, and nothing else:
{"note_1": "...", "note_2": "..."}

How to write each note:
- 50 to 120 words. Never under 40 or over 150. Terse styles reach 50 words too: add impressions, never more facts.
- Write it as that recruiter, in their style. Real recruiters sound nothing alike: the six styles must read as six different people, not one form filled in six ways.
- Put each fact in the recruiter's own words, inside natural sentences, following its wording instruction. The examples in an instruction show the idea; do not copy them word for word. Never copy the instructions or the data labels. A fact worded another way is said only that way: never add the plain words as well, such as "so she is actively looking" or "so, VP Sales".
- Write it as of its date: describe things as they stood that day and never mention anything that happened later. Do not write the date itself.
- Use the person's first name or pronouns; the full name at most once.
- Colour comes from how the person came across and the note's small-talk topic only. With no topic, write no small talk at all. Never bring in any other personal subject: no pets, family, food, weather, holidays, laughing or jokes, unless that is the topic.
- Typos, abbreviations and half sentences are fine where the style calls for them, but never in names, titles, numbers or the words that carry a fact. Never abbreviate a title or a company name. Names of people and companies, and titles, keep their capital letters even in a lowercase style.

Carry every fact given for a note, so that a careful reader of that note alone takes it in exactly one way: the same company, title level, years, city, job-search status, pay band, stage and reason. Each note carries only its own facts: a fact given for another note of the same person must not appear in it, nor be denied or hinted at. Company names are always written in full, exactly as given. Years are written as numbers. A pay figure stays inside its range.

Never add a fact of these kinds unless that note's facts give it, not even as a hint, a guess, an inference or a denial:
- any job, title, level, function or promotion, past or present, including the person's current job and employer, and whether a move was a step up
- any company name, or anything about a company: industry, product, funding stage, investors, ownership, revenue, size, headcount, offices or headquarters
- any year, month, date, season or length of time, such as "three years in", "next quarter", "a 15-minute call" or "for a while now"
- any place: city, country, region, neighbourhood, where they live, travel or come from
- relocation, or being willing or unwilling to move
- pay, salary, bonus, equity or any amount of money
- whether they are looking for a job, open to one, settled, or interviewing anywhere, including hints such as being in no hurry, restless, steady, distracted by other plans, worth a call if something comes up, or worth keeping in touch with
- what role they want next, their ambitions or career plans
- searches, interviews, shortlists, offers, placements, rejections or withdrawals, with our firm or anyone else
- any other number

Keep the words "open", "actively", "looking", "settled", "relocate", "move", "leave", "interviewing" and "offer" for the facts that need them. Never use them in colour: not "an open conversation", "open about it", "looking well", "settled in", "moving on to another topic".`;

export function notesPrompt(input: NotesInput): { system: string; user: string } {
  const first = input.name.split(" ")[0] ?? input.name;
  const pronouns = input.pronoun === "she" ? "she/her" : "he/him";
  const notes = input.notes.map((note) => {
    const kind = note.kind === "call" ? `the recruiter's summary of a phone call with ${first}` : "the recruiter's own note";
    const facts = note.facts.length === 0 ? ["- None. Write impressions and small talk only."] : note.facts.map((fact) => `- ${factData(fact)} ${fact.how}`);
    return [
      `Note seq ${note.seq}`,
      `Date: ${note.writtenOn}`,
      `Kind: ${kind}`,
      `Recruiter: ${note.recruiter.name}. Style: ${note.recruiter.style}.`,
      `${first} came across as: ${note.manner}.`,
      `Small talk: ${note.smallTalk ?? "none in this note"}.`,
      "Length: 50 to 120 words, whatever the style.",
      "Facts this note must carry, and no others:",
      ...facts,
    ].join("\n");
  });
  const keys = input.notes.map((note) => `note_${note.seq}`).join(", ");
  const user = [
    `Person: ${input.name} (${pronouns}), first name ${first}.`,
    `Write ${input.notes.length} notes.`,
    ...notes,
    `Reply with one json object holding all ${input.notes.length} notes, one string each, with exactly these keys and no others: ${keys}.`,
  ].join("\n\n");
  return { system: SYSTEM_PROMPT, user };
}

// Identifies the prompt's wording, so notes written with an older prompt can be found and
// rewritten on purpose. It changes whenever the instructions, the data lines or any way of
// wording a fact change.
const EXAMPLE_FACTS: FactData[] = [
  { kind: "seat", company: "Example Labs", function: "Sales", level: "VP", startYear: 2019, endYear: null, held: "now", newMove: true },
  { kind: "seat", company: "Example Labs", function: "Sales", level: "VP", startYear: 2019, endYear: null, held: "now", newMove: false },
  { kind: "seat", company: "Example Labs", function: "Sales", level: "VP", startYear: 2015, endYear: 2018, held: "before", newMove: false },
  ...CITIES.map((city) => ({ kind: "relocation" as const, cities: [city] })),
  ...(["settled", "open", "actively looking"] as const).map((availability) => ({ kind: "availability" as const, availability })),
  { kind: "pay", fromK: 250, topK: 300 },
  { kind: "pay", fromK: 650, topK: null },
  ...LEVELS.map((level) => ({ kind: "next seat" as const, function: "Sales" as const, level })),
  ...Object.keys(DETAIL_INDIRECT).map((value) => ({
    kind: "company" as const,
    company: "Example Labs",
    attribute: REVENUE_BANDS.some((band) => band === value) ? ("revenue" as const) : OWNERSHIPS.some((owner) => owner === value) ? ("ownership" as const) : ("stage" as const),
    value,
    worksThere: true,
  })),
  ...SEARCH_STAGES.flatMap((stage) =>
    (stage === "placed" ? [null] : REASONS).map((reason) => ({ kind: "candidacy" as const, company: "Example Labs", function: "Sales" as const, level: "VP" as const, year: 2019, stage, reason })),
  ),
];
export const PROMPT_VERSION = createHash("sha256")
  .update(SYSTEM_PROMPT)
  .update(JSON.stringify([SMALL_TALK, MANNERS, CITY_POINTERS, RELATIONS]))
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
          smallTalk: null,
          manner: "example",
          facts: EXAMPLE_FACTS.flatMap((fact) => {
            const ways = waysToSay(fact, 275);
            return [ways.plain, ...ways.indirect].map((how) => ({ ...fact, say: "plain" as const, how }));
          }),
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
