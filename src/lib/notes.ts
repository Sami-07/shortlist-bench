import { createHash } from "node:crypto";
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
  recruiter: { name: string; style: string; habits: string[] };
  facts: FactDetail[];
  // The subject from the person's own work the note talks about, or null for none.
  workTopic: string | null;
  // The one personal topic the note may chat about, or null for none.
  smallTalk: string | null;
  // How the person came across, for the note to show rather than name.
  manner: string;
  opening: string;
};

export type NotesInput = { personId: number; name: string; pronoun: "she" | "he"; notes: NoteInput[] };

// The seat a person holds on a date: the last one started by that year.
export const seatOn = <T extends { startYear: number }>(seats: T[], writtenOn: string) => seats.findLast((seat) => seat.startYear <= Number(writtenOn.slice(0, 4)));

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
    const jobThen = seatOn(person.seats, writtenOn);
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
  const jobFunction = person.seats.at(-1)?.function;
  if (!jobFunction) throw new Error(`Person ${personId} has no seats`);
  const firstName = visible.name.split(" ")[0] ?? "";
  // A person's notes never share a topic.
  const smallTalk: string[] = [...SMALL_TALK];
  shuffle(randomFor(firm.seed, "person", personId, "note-small-talk"), smallTalk);
  const workTopics: string[] = [...WORK_TOPICS[jobFunction]];
  shuffle(randomFor(firm.seed, "person", personId, "note-work-topic"), workTopics);
  return {
    personId,
    name: visible.name,
    pronoun: FEMININE_FIRST_NAMES.includes(firstName) ? "she" : "he",
    notes: plan.map((note) => {
      const random = randomFor(firm.seed, "person", personId, "note-colour", note.seq);
      const found = RECRUITERS[note.recruiter];
      if (!found) throw new Error(`Unknown recruiter ${note.recruiter}`);
      const habits: string[] = [...found.habits];
      shuffle(random, habits);
      const workTopic = random.chance(WORK_TOPIC_SHARE) ? (workTopics[note.seq - 1] ?? null) : null;
      const talk = random.chance(SMALL_TALK_SHARE) ? (smallTalk[note.seq - 1] ?? null) : null;
      const facts = note.facts.map((fact) => {
        const data = detail(fact, note.writtenOn);
        return { ...data, ...wording(randomFor(firm.seed, "person", personId, "note-wording", factCode(fact)), data) };
      });
      const openings = [
        ...OPENINGS,
        ...(workTopic ? ["Open with the work topic."] : []),
        ...(facts.length > 0 ? [OPEN_WITH_FACT] : []),
        ...(talk ? ["Open with the personal topic."] : []),
      ];
      return {
        seq: note.seq,
        writtenOn: note.writtenOn,
        kind: note.kind,
        recruiter: { name: found.name, style: found.style, habits: habits.slice(0, HABITS_PER_NOTE) },
        facts,
        workTopic,
        smallTalk: talk,
        manner: random.pick(MANNERS),
        opening: random.pick(openings),
      };
    }),
  };
}

// Other ways a note may name a relocation city: a district inside it, always written with its
// state or country when the city has one of its own in the list, or a nickname. Each points to
// one city of the list and no other: a district that is its own town, or a name used in several
// places, is not here.
type CityPointers = { districts: string[]; region: string | null; nickname: string | null };
export const CITY_POINTERS: Record<City, CityPointers> = {
  "San Francisco": { districts: ["Haight-Ashbury", "Pacific Heights"], region: null, nickname: null },
  "New York": { districts: ["Brooklyn", "Manhattan"], region: null, nickname: "the Big Apple" },
  Boston: { districts: ["Back Bay", "Beacon Hill"], region: "Massachusetts", nickname: "Beantown" },
  Austin: { districts: ["South Congress", "Zilker"], region: "Texas", nickname: null },
  Seattle: { districts: ["Ballard", "Capitol Hill"], region: "Washington State", nickname: "the Emerald City" },
  Chicago: { districts: ["Wicker Park", "Lincoln Park"], region: "Illinois", nickname: "the Windy City" },
  Denver: { districts: ["LoDo", "Cherry Creek"], region: "Colorado", nickname: "the Mile High City" },
  "Los Angeles": { districts: ["Hollywood", "Los Feliz"], region: null, nickname: "the City of Angels" },
  Atlanta: { districts: ["Buckhead", "Inman Park"], region: "Georgia", nickname: null },
  Toronto: { districts: ["Leslieville", "the Distillery District"], region: "Canada", nickname: null },
  London: { districts: ["Hackney", "Islington"], region: "the UK", nickname: null },
  Berlin: { districts: ["Kreuzberg", "Prenzlauer Berg"], region: "Germany", nickname: null },
  Amsterdam: { districts: ["the Jordaan", "De Pijp"], region: "the Netherlands", nickname: null },
  Paris: { districts: ["the Marais", "Montmartre"], region: "France", nickname: null },
  Dublin: { districts: ["Rathmines", "Ballsbridge"], region: "Ireland", nickname: null },
  "Tel Aviv": { districts: ["Jaffa", "Neve Tzedek"], region: "Israel", nickname: null },
  Singapore: { districts: [], region: null, nickname: "the Lion City" },
};

// Every name a note may use for a city: its own, its districts, its state or country and its nickname.
export function cityNames(city: City): string[] {
  const { districts, region, nickname } = CITY_POINTERS[city];
  return [city, ...districts, ...(region ? [region] : []), ...(nickname ? [nickname] : [])];
}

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
const SMALL_TALK_SHARE = 1 / 3;
// What the person did in the conversation, for the note to tell in the recruiter's words. A
// behaviour rather than a trait, so the note shows the manner instead of naming it. None uses
// "they", which notes copied as the person's pronoun.
export const MANNERS = [
  "answered most questions with a short story", "paused for a long moment before each answer", "corrected a word mid-sentence to get it exactly right",
  "laughed more than once at a slip of the tongue", "asked plenty of questions back", "spoke fast and finished other people's sentences",
  "gave one-line answers at first, then talked freely", "kept bringing the talk back to colleagues", "used a dry aside instead of a direct answer",
  "listened to the whole question before saying anything", "turned each point into a short list", "gave the credit to colleagues whenever praised",
  "disagreed politely with a point and explained why", "spoke softly and chose each word with care", "sketched a framework before giving an opinion",
  "kept the tone formal and said thank you twice", "got visibly excited about a small detail", "cut a long question short to get to the point",
  "readily admitted not knowing something", "made a self-deprecating joke early on", "asked for a question to be put more precisely",
  "summed up a long answer in one neat line", "answered a question with a question before giving a view", "stayed calm when pushed on a weak point",
  "brought every answer back to the customer", "gave blunt opinions", "chatted easily and wandered off topic now and then",
  "explained a complicated point in one plain sentence", "spoke warmly about people hired or coached", "checked the question was understood before answering",
] as const;

// A subject from the person's own work for a note to talk about: what they think or how they do
// it. None names a level, company, size, stage, number, date, place, search outcome or move, and
// none shows how senior the person is, so the note can add colour without adding a fact.
export const WORK_TOPICS: Record<JobFunction, string[]> = {
  Engineering: [
    "how they run incident reviews without blame", "why they push for small, frequent releases", "how they decide when to pay down technical debt",
    "what they look for when hiring engineers", "their view on code review etiquette", "how they keep on-call humane",
    "a migration that taught them to plan the rollback first", "their take on build-versus-buy decisions", "how they run architecture reviews",
    "why they pair new engineers with a buddy", "why they distrust most engineering productivity metrics", "their view on monorepos",
    "how they handle a project that is running late", "how they write design documents", "how they balance platform work against features",
    "how they keep security part of everyday engineering", "their view on estimates and deadlines", "how they grow engineers into technical leads",
    "their take on testing in production", "how they keep documentation from going stale",
  ],
  Product: [
    "how they run customer discovery interviews", "why they remove features nobody uses", "how they write a product brief",
    "a launch that taught them to talk to support first", "their view on roadmaps as promises", "how they decide what not to build",
    "how they work with design on early sketches", "when A/B tests mislead", "how they set product goals with engineering",
    "what they look for when hiring product managers", "how they handle a loud customer asking for a custom feature", "their view on pricing experiments",
    "how they run a product review", "why they read support tickets after a launch", "their stance on feature flags",
    "how they tell whether a feature worked", "how they say no to sales requests", "their view on beta programmes",
    "how they keep a backlog from rotting", "where users drop off in onboarding flows",
  ],
  Sales: [
    "how they run a forecast review", "what they look for when hiring account executives", "a lost deal that changed how they qualify leads",
    "their view on discounting to close a deal", "how they coach sellers on discovery calls", "why they bring sales engineers into early meetings",
    "how they build territory plans", "how they handle a deal that stalls in legal review", "their view on how much selling should live in the CRM",
    "how they run deal reviews", "how they work with marketing on lead quality", "their stance on cold outreach",
    "how they onboard new sellers", "why they reach several people inside a buyer's team", "how they handle procurement teams",
    "what makes a good mutual action plan", "why they role-play objections", "their take on selling to technical buyers",
    "how they keep a pipeline honest", "how they decide when to walk away from a deal",
  ],
  Marketing: [
    "how they brief a creative agency", "their view on brand versus performance marketing", "a campaign that taught them to test the message first",
    "how they judge content that does not convert directly", "what they look for when hiring marketers", "their stance on gated content",
    "how they agree with sales what counts as a qualified lead", "how they build customer case studies", "their take on events as a channel",
    "how they run launches with the product team", "their view on attribution models", "how they keep a brand voice consistent",
    "how they decide which channels to cut", "their view on community building", "how they test pricing pages",
    "how they write positioning statements", "their take on influencer partnerships", "how they run customer advisory groups",
    "why they talk to customers before writing copy", "how they handle a launch that lands badly",
  ],
  Finance: [
    "how they build a rolling forecast", "their view on zero-based budgeting", "how they work with sales on deal approvals",
    "how they keep the close process tidy", "what they look for when hiring analysts", "their take on scenario planning",
    "how they explain unit economics to colleagues outside finance", "their view on finance systems versus spreadsheets", "how they run budget reviews with other teams",
    "how they think about cash discipline", "an audit that taught them to document as they go", "their stance on central versus local spending decisions",
    "how they set up purchase approval rules", "their view on discount policy", "how they work with legal on contracts",
    "how they make management reports readable", "their take on automating reconciliations", "how they handle a forecast miss",
    "their view on negotiating with vendors", "how they keep finance close to the rest of the business",
  ],
  "Customer Success": [
    "how they plan renewals", "their view on customer health scores", "how they handle an angry customer's escalation",
    "what they look for when hiring customer success managers", "a lost account that taught them to spot risk earlier", "how they bring customer feedback to the product team",
    "their stance on charging for onboarding", "how they run business reviews with customers", "their take on segmenting customers by need",
    "how they build onboarding playbooks", "their view on customer success owning upsell targets", "how they measure adoption",
    "how they take accounts over from sales", "their view on user groups", "how they keep support and success from overlapping",
    "how they coach their team through difficult conversations", "their take on automated outreach for smaller customers", "how they run a review of a lost customer",
    "their stance on customer advisory groups", "how they decide which customers get a named manager",
  ],
};
const WORK_TOPIC_SHARE = 0.85;

// Ways to begin a note, so no recruiter starts every note the same way. A note with a work topic,
// facts or a personal topic may also open with one of those.
export const OPEN_WITH_NAME = "Open with the person's first name.";
const OPENINGS = ["Open with something the person said, in the recruiter's words.", "Open with an impression of the person, shown through what they did.", OPEN_WITH_NAME];
const OPEN_WITH_FACT = "Open with the first of this note's own facts.";
const HABITS_PER_NOTE = 2;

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

const DETAIL_WORDS: Record<string, string[]> = {
  Public: ["publicly listed"],
  "Series D+": ["Series D+", "Series D or later"],
  Seed: ["Seed", "seed-stage"],
  "venture-backed": ["venture-backed", "VC-backed"],
  "private-equity-backed": ["PE-backed", "private-equity-backed"],
  public: ["publicly traded"],
  bootstrapped: ["bootstrapped"],
};
// The words a company detail said plainly is written with.
export const detailWords = (fact: { attribute: CompanyDetail; value: string }) => DETAIL_WORDS[fact.value] ?? [fact.attribute === "revenue" ? `${fact.value} in revenue` : fact.value];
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
      const title = titleOf(fact.function, fact.level);
      const job = `${title} (or any title from the list for it) at ${fact.company}`;
      if (fact.held === "before") {
        return {
          plain: `Write that the person was ${job}, from ${fact.startYear} to ${fact.endYear}.`,
          indirect: [
            `Tell it as part of the person's career story: the title, the company and both years. ${own}`,
            `Put the title, the company and both years inside a longer sentence that is mainly about the work topic or the person. ${own}`,
          ],
        };
      }
      if (fact.newMove) {
        return {
          plain: `Write that the person has a new job: ${title} at ${fact.company}, since ${fact.startYear}.`,
          indirect: [
            `Convey the job change without the word "moved": the person is now ${job}, since ${fact.startYear}. ${own}`,
            `Convey that ${fact.company} hired the person as ${title} in ${fact.startYear}. ${own}`,
            `Give it as news the person shared: the new job, ${job}, since ${fact.startYear}. ${own}`,
          ],
        };
      }
      return {
        plain: `Write that the person is ${job}, since ${fact.startYear}.`,
        indirect: [
          `Say that the person joined ${fact.company} as ${title} (or any title from the list for it) in ${fact.startYear} and holds that title now. ${own}`,
          `Put the title, the company and the year inside a longer sentence that is mainly about the work topic or the person. ${own}`,
        ],
      };
    }
    case "relocation":
      return { plain: `Name each city and write that the person would relocate there.`, indirect: fact.cities.flatMap(cityWays) };
    case "availability": {
      const avoid = {
        settled: 'Do not use "settled", "looking" or "open".',
        open: 'Do not use "open", "looking" or "actively".',
        "actively looking": 'Do not use "actively", "looking" or "open".',
      }[fact.availability];
      return {
        settled: {
          plain: `Write that the person is settled and not looking.`,
          indirect: [
            `Convey that the person means to stay in the current job and is not weighing other roles. ${avoid} ${own}`,
            `Convey that the person has no plans to leave the current job and would turn down any approach for now. ${avoid} ${own}`,
            `Convey that the person is too happy in the current job to think about leaving. ${avoid} ${own}`,
          ],
        },
        open: {
          plain: `Write that the person is open to the right role, and is not job hunting.`,
          indirect: [
            `Convey that the person would take a call if the right thing came up, but is not hunting. ${avoid} ${own}`,
            `Convey that the person would listen to something exceptional, but is not chasing anything. ${avoid} ${own}`,
            `Convey that the person is content, but would hear us out for a really good fit, and is not hunting. ${avoid} ${own}`,
          ],
        },
        "actively looking": {
          plain: `Write that the person is actively looking.`,
          indirect: [
            `Convey that the person is already interviewing with other companies. ${avoid} ${own}`,
            `Convey that the person has told their boss they are leaving and wants the next job lined up. ${avoid} ${own}`,
            `Convey that the person wants out now and is chasing new roles hard. ${avoid} ${own}`,
          ],
        },
      }[fact.availability];
    }
    case "pay": {
      const named = "in a sentence that names it as the pay the person expects (their pay, salary, comp or package)";
      return {
        plain: `Give the pay the person expects as the one figure ${money(payK)}, written with "$" and "k", ${named}.`,
        indirect: [
          `Give the pay the person expects the way people say it aloud, in words, without "$", "k" or "thousand": "${spokenThousands(payK)}", ${named}.`,
          `Give the pay the person expects as just "${payK}", without "$", "k" or "thousand", ${named}.`,
        ],
      };
    }
    case "next seat":
      return { plain: `Write that the person wants this role next, named with one of the titles listed.`, indirect: nextSeatWordings(fact).map((wording) => wording.how) };
    case "company": {
      const words = quoted(detailWords(fact));
      return {
        plain: `Write the company's full name with ${words}.`,
        indirect: [`Write the company's full name and convey that ${DETAIL_INDIRECT[fact.value] ?? fact.value}${fact.attribute === "revenue" ? `, with the amounts in words, never as "$" and "M"` : fact.attribute === "ownership" ? `, without the word "backed"` : ""}. ${own}`],
      };
    }
    case "candidacy": {
      const keep = "Keep the role's title, our client's full name and the year, and make clear the person was a candidate in a search our firm ran for that client.";
      if (fact.reason === null) {
        return {
          plain: `Write that we placed the person in that role. ${keep}`,
          indirect: STAGE_INDIRECT.placed.map((stage) => `Convey that ${stage}, without the word "placed". ${keep} ${own}`),
        };
      }
      const why = fact.reason;
      const reasonWords = quoted(REASON_PHRASES[why].filter((phrase) => phrase !== "wouldn't relocate"));
      return {
        plain: `Write how far the person got, with ${quoted(STAGE_PHRASES[fact.stage])}, and that the person was not placed, with ${reasonWords}. Mention no later stage. ${keep}`,
        indirect: STAGE_INDIRECT[fact.stage].flatMap((stage) =>
          REASON_INDIRECT[why].map(
            (reason) => `Convey that ${stage}, and that ${reason}. Do not write "not placed" or the stage's own name. ${keep} ${own}`,
          ),
        ),
      };
    }
  }
}

// Each way to put a wanted role another way, with the sentence it asks the writer for, which a
// reader may quote back. Half of all people want the level they already hold, so a wording must
// be true from any level and must not reveal the person's current one.
export function nextSeatWordings(role: { function: JobFunction; level: Level }): { how: string; said: string }[] {
  const area = role.function === "Customer Success" ? "customer success" : role.function.toLowerCase();
  const team = `${/^[aeiou]/.test(area) ? "an" : "a"} ${area} team`;
  const sayings: Record<Level, [lead: string, said: string][]> = {
    "C-level": [
      ["Without writing the title or its letters, say that", `the role the person wants next is the most senior ${area} job at a company, the one that reports to the chief executive`],
      ["Without writing the title or its letters, say that", `the person wants to run all of ${area} at a company next, reporting to the CEO`],
    ],
    SVP: [
      ["Without writing the title, say in a sentence that", `the next role the person wants is a senior vice president's job in charge of ${area}`],
      ["Without writing the title, say that", `the person wants to lead ${area} next as a senior vice president`],
    ],
    VP: [
      ["Without writing the title, say that", `the person wants to run ${area} next as a vice president`],
      ["Without writing the title, say in a sentence that", `the next role the person wants is a vice president's job in charge of ${area}`],
    ],
    "Senior Director": [
      ["Without writing the title, say that", `the person wants to lead ${area} next as a senior director`],
      ["Without writing the title, say that", `the role the person wants next is at senior director level, in ${area}`],
    ],
    Director: [
      ["Without writing the title, say that", `the person wants to run ${team} next as its director`],
      ["Without writing the title, say that", `the role the person wants next is at director level, in ${area}`],
    ],
  };
  return sayings[role.level].map(([lead, said]) => ({ how: `${lead} ${said}. Use your own words.`, said }));
}

// Who the person has in a city, for pointing at it through a part of it.
export const RELATIONS = ["sister lives", "brother lives", "parents live", "partner's family lives", "oldest friend lives", "in-laws live", "grown-up daughter lives", "cousins live"];

function cityWays(city: City): string[] {
  const { districts, region, nickname } = CITY_POINTERS[city];
  const avoid = `Do not write "${city}" or the word "relocate".`;
  const clearly = "Say clearly that the person would move there, not only that it would be nice.";
  return [
    `Name ${city}, without the word "relocate", and say clearly that the person would make the move there. Use your own words.`,
    ...districts.flatMap((district) =>
      RELATIONS.map((relation) =>
        region
          ? `${avoid} Point to it through ${district}, in ${region}: the person's ${relation} in ${district}, and the person would move there to be near them. Write "${district}" and "${region}" exactly, naming ${region} only to say where ${district} is. ${clearly} Use your own words.`
          : `${avoid} Point to it through ${district}: the person's ${relation} in ${district}, and the person would move there to be near them. Write "${district}" exactly. ${clearly} Use your own words.`,
      ),
    ),
    ...(nickname ? [`${avoid} Call it "${nickname}". ${clearly} Use your own words.`] : []),
  ];
}

const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TENS = ["", "ten", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
// 275 as "two-seventy-five", 280 as "two-eighty", 300 as "three hundred". 610 is "six hundred and
// ten", since "six-ten" was read as six to ten hundred.
function spokenThousands(k: number): string {
  const hundreds = ONES[Math.floor(k / 100)] ?? "";
  const rest = k % 100;
  if (rest === 0) return `${hundreds} hundred`;
  const tens = TENS[Math.floor(rest / 10)] ?? "";
  const ones = ONES[rest % 10] ?? "";
  if (rest <= 10) return `${hundreds} hundred and ${rest === 10 ? "ten" : ones}`;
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

// The fact as data, for the writer. How to word it follows on the same line. A fact to be put in
// other words gets no plain words here for a company detail, a job search or a placement,
// since notes copied them beside the other words.
function factData(fact: FactDetail): string {
  if (fact.say === "indirect") {
    if (fact.kind === "company") return `Company detail: "${fact.company}" (where the person ${fact.worksThere ? "works" : "worked before"}).`;
    if (fact.kind === "availability") return "Job search.";
    if (fact.kind === "candidacy" && fact.reason === null) return `Past search with our firm, in ${fact.year}: the ${quoted(titleVariants(fact.function, fact.level))} search for our client "${fact.company}".`;
  }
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

You are given one person and the notes to write about them. Each note has a date, a kind (a recruiter's own note, or the recruiter's summary of a phone call with the person), the recruiter who wrote it with their voice and two habits for this note, how to open it, the person's manner, a subject from the person's own work, a personal topic, and the facts it must carry, each with how to word it. The work subject, the personal topic and the facts may be absent.

Reply with json only: one object with a key per note, named by its seq, in the order given, and nothing else:
{"note_1": "...", "note_2": "..."}

How to write each note:
- As long as its length line says. Never under 40 or over 150 words.
- Write it as that recruiter: their voice and this note's two habits. The habits are things to do in the writing, never to mention: no remark about typos, punctuation marks, sentences, points or the note itself, and no naming of a semicolon, dash, bracket or question mark. The six recruiters must read as six different people, and one recruiter's notes must not read like copies of each other.
- Begin as the opening line says. Never begin with "Spoke with", "Call with", "Had a", "What a", "Quick call", "Conv" or "Summary".
- When the note has a work subject, most of the note is about it: two or three sentences on what the person thinks about it or how they do it, as they told the recruiter. Invent a view or a habit that fits, in general terms only. It names no company, client, customer, team size, level, title, number, date, place, funding or revenue, no result of a search or a hire, nothing about whom the person manages or how senior they are, and nothing about leaving, staying or wanting another job.
- Tell what the person did, as given in their manner, in the recruiter's own words; it is how the note shows what they are like.
- Bring in no role, opening, mandate, search or process beyond the facts given: the person does not ask about one, and the recruiter does not discuss one or plan to put them forward.
- With no personal topic, write nothing personal at all; with one, keep it to a sentence. Never bring in any other personal subject: no pets, family, food, weather, holidays, laughing or jokes, unless that is the topic.
- Put each fact in the recruiter's own words, inside natural sentences, following its wording instruction. An instruction tells you what to convey, not what to write: never copy its words into the note. A fact worded another way is said only that way: never add the plain words as well, such as "so she is actively looking", "so, VP Sales" or "half a billion a year in sales, over $500M in revenue".
- Never describe how a fact was said or given: no "said it plainly", "no hedging", "said flat out", "without blinking" or "without any fuss". Give the fact and move on.
- Pay is always named as the pay the person expects, in words such as pay, salary, comp or package: a figure called only "her number", "a figure" or "the numbers" is not enough.
- A past search is one our firm ran for a client, with the person as a candidate. Make that clear: it must never read as if the person ran the search.
- Write it as of its date: things as they stood that day, nothing that happened later. Do not write the date itself.
- Use the person's first name or the pronouns given, never the other ones; the full name at most once.
- The last sentence is about the person, their work or their plans as given. Never end on the note itself, the call, what was or was not said, or what the recruiter will do: no "nothing more to add", "the note ends there", "noted for the file", "no agenda behind the call", following up, keeping in touch or keeping the person in mind.
- Never write a line, label or sentence about something the note does not cover or the person did not say, such as a topic that did not come up. A note with no work subject and no personal topic is short: the facts, what the person did, and the recruiter's impression of them.
- Never begin a note with the person's title or employer, and never write them in it, unless that note's facts give them.
- Typos, abbreviations and half sentences are fine where the voice calls for them, but never in the words that give a fact, and never in names, titles or numbers. A typo never makes another real word, and punctuation is never doubled. Never abbreviate a title or a company name. Names of people and companies, and titles, keep their capital letters even in a lowercase voice.
- Every sentence must be understandable English. Shorthand is fine, but never drop the words that carry the meaning, cut a sentence off, or refer to something the note does not say, such as "same view as before".

Carry every fact given for a note, so that a careful reader of that note alone takes it in exactly one way: the same company, title level, function, years, city, job-search status, pay band, stage and reason. Each note carries only its own facts: a fact given for another note of the same person must not appear in it, nor be denied or hinted at. Company names are always written in full, exactly as given. Years are written as numbers. A pay figure stays inside its range.

Roles: say only what a role is. Never say or suggest that a role, held or wanted, is a promotion, a step up or sideways, the person's first at its level, a level they have not reached yet, or a change from what they had: no "step", "up to", "first", "make", "reach", "finally", "another" or "one day" about a role. Never comment on how big a move or a change is, and never judge whether the person is ready for, suited to or realistic about a role.

Never add a fact of these kinds unless that note's facts give it, not even as a hint, a guess, an inference or a denial:
- any job, title, level, function or promotion, past or present, including the person's current job and employer
- any company name, or anything about a company: industry, product, customers, funding stage, investors, ownership, revenue, size, age, growth, headcount, offices or headquarters
- any year, month, date, season or length of time, such as how long the person has held a job, how long the call lasted, "next quarter" or "for a while now"
- any place: city, country, region, neighbourhood, where they live, travel or come from. A relocation city is pointed to only as its instruction says.
- relocation, or being willing or unwilling to move
- pay, salary, bonus, equity or any amount of money
- whether they are looking for a job, open to one, settled, or interviewing anywhere, including hints such as being in no hurry, restless, steady, distracted by other plans, worth a call if something comes up, or worth keeping in touch with
- what role they want next, their ambitions or career plans
- searches, interviews, shortlists, offers, placements, rejections or withdrawals, with our firm or anyone else
- any other number

Keep the words "open", "actively", "looking", "settled", "relocate", "move", "leave", "interviewing" and "offer" for the facts that need them. Never use them in colour: not "an open conversation", "open about it", "looking well", "settled in", "moving on to another topic". Job-search words are about the job, never about place: no "not going anywhere" or "staying put".`;

const companiesOf = (notes: NoteInput[]) => [...new Set(notes.flatMap((note) => note.facts.flatMap((fact) => ("company" in fact ? [fact.company] : []))))];

export function notesPrompt(input: NotesInput): { system: string; user: string } {
  const first = input.name.split(" ")[0] ?? input.name;
  const pronouns = input.pronoun === "she" ? "she/her" : "he/him";
  const notes = input.notes.map((note) => {
    const kind = note.kind === "call" ? `the recruiter's summary of a phone call with ${first}` : "the recruiter's own note";
    const facts = note.facts.length === 0 ? ["- None."] : note.facts.map((fact) => `- ${factData(fact)} ${fact.how}`);
    return [
      `Note seq ${note.seq}`,
      `Date: ${note.writtenOn}`,
      `Kind: ${kind}`,
      `Recruiter: ${note.recruiter.name}. Voice: ${note.recruiter.style}. Habits in this note: ${note.recruiter.habits.join("; ")}.`,
      // Lowercase voices wrote the person's name in lowercase at the start of a sentence.
      ...([note.recruiter.style, ...note.recruiter.habits].some((text) => text.includes("lowercase"))
        ? [`Even at the start of a sentence, write "${first}" with its capital letter, as in "${first} said", never "${first.toLowerCase()} said".`]
        : []),
      `${first}'s manner: ${note.manner}.`,
      // An absent subject or topic gets no line: a "none" line was copied into notes as "no work topic today".
      ...(note.workTopic ? [`Work subject: ${note.workTopic}.`] : []),
      ...(note.smallTalk ? [`Personal topic: ${note.smallTalk}.`] : []),
      `Length: ${note.workTopic || note.smallTalk ? "50 to 130" : "50 to 90"} words, whatever the voice.`,
      "Facts this note must carry, and no others:",
      ...facts,
      ...companiesOf(input.notes.filter((other) => other.seq !== note.seq))
        .filter((company) => !companiesOf([note]).includes(company))
        .map((company) => `Do not write "${company}" in this note: it belongs to another note.`),
      // After the facts, so "the first of this note's facts" is read as one of them.
      `Opening: ${note.opening}`,
    ].join("\n");
  });
  const keys = input.notes.map((note) => `note_${note.seq}`).join(", ");
  const user = [
    `Person: ${input.name} (${pronouns}), first name ${first}. Write "${first}" with its capital letter every time, even in a lowercase voice: never "${first.toLowerCase()}".`,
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
  .update(JSON.stringify([SMALL_TALK, MANNERS, CITY_POINTERS, RELATIONS, WORK_TOPICS, OPENINGS, OPEN_WITH_FACT, RECRUITERS]))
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
          recruiter: { name: "Example", style: "example in lowercase", habits: [] },
          workTopic: null,
          smallTalk: null,
          manner: "example",
          opening: "example",
          facts: EXAMPLE_FACTS.flatMap((fact) => {
            const ways = waysToSay(fact, 275);
            return [ways.plain, ...ways.indirect].map((how) => ({ ...fact, say: "plain" as const, how }));
          }),
        },
        { seq: 2, writtenOn: "2020-01-02", kind: "note", recruiter: { name: "Example", style: "example", habits: [] }, workTopic: null, smallTalk: null, manner: "example", opening: "example", facts: [] },
      ],
    }).user,
  )
  .digest("hex")
  .slice(0, 12);
