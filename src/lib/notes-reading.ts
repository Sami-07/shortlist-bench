import { z } from "zod";
import {
  CITIES,
  FUNCTIONS,
  LEVELS,
  OWNERSHIPS,
  REASONS,
  REVENUE_BANDS,
  SEARCH_STAGES,
  STAGES,
  type City,
  type JobFunction,
  type Level,
} from "./facts";
import { titleVariants } from "./firm-visible";
import { CITY_POINTERS, cityNames, nextSeatWordings, RELATIONS, type FactDetail, type NoteInput } from "./notes";
import { escape, mentions } from "./notes-scan";

// A blind reading of one note: the tested facts it states, read without its plan, in the same
// closed vocabulary as the hidden facts, so code can compare it with the plan exactly. The notes
// job asks the notes model for one per note as a quality gate, and the spot check asks Claude
// Haiku, a different model family, on a sample.

const NOT_STATED = "not stated";
// A level, function, city or job-search status the note gestures at without making exactly one
// of them clear. It always fails the comparison: a key cannot be built on it.
const UNCLEAR = "unclear";
const JOB_SEARCH = [NOT_STATED, "settled", "open", "actively looking", UNCLEAR] as const;
const DETAILS = ["funding stage", "ownership", "revenue", "industry", "size", "other"] as const;
const OTHER_KINDS = ["place", "time", "number", "job search hint", "moving hint", "pay hint", "next role hint"] as const;
const FUNCTION = z.enum([...FUNCTIONS, NOT_STATED, UNCLEAR]);
const LEVEL = z.enum([...LEVELS, NOT_STATED, UNCLEAR]);

// The notes model sometimes writes null for an empty list.
const items = <T extends z.ZodType>(item: T) =>
  z
    .array(item)
    .nullable()
    .transform((value) => value ?? []);

const Job = z.object({
  company: z.string(),
  function: FUNCTION,
  level: LEVEL,
  start_year: z.number().nullable(),
  end_year: z.number().nullable(),
  current: z.boolean(),
});
export const NoteReading = z.object({
  jobs: items(Job),
  relocation_places: items(z.string()),
  job_search: z.enum(JOB_SEARCH),
  pay_k: items(z.number()),
  next_roles: items(z.object({ function: FUNCTION, level: LEVEL })),
  company_details: items(z.object({ company: z.string(), detail: z.enum(DETAILS), value: z.string() })),
  past_searches: items(
    z.object({
      client: z.string(),
      function: FUNCTION,
      level: LEVEL,
      year: z.number().nullable(),
      furthest_stage: z.enum(SEARCH_STAGES),
      placed: z.boolean(),
      reason: z.enum(REASONS).nullable(),
    }),
  ),
  step_up: items(z.string()),
  implied_jobs: items(z.string()),
  // A reader sometimes invents a kind outside the list; the fields above still hold every fact.
  other: items(z.object({ kind: z.string(), text: z.string() })).transform((items) =>
    items.flatMap((item) => OTHER_KINDS.filter((kind) => kind === item.kind).map((kind) => ({ kind, text: item.text }))),
  ),
  unclear_sentences: items(z.string()),
});
export type NoteReading = z.infer<typeof NoteReading>;
export const EMPTY_READING: NoteReading = {
  jobs: [],
  relocation_places: [],
  job_search: NOT_STATED,
  pay_k: [],
  next_roles: [],
  company_details: [],
  past_searches: [],
  step_up: [],
  implied_jobs: [],
  other: [],
  unclear_sentences: [],
};

const list = (items: readonly string[]) => items.join(", ");

// Definitions only: the reader is never shown the writer's wordings, so it is not primed to
// recognise exactly the phrases the writer was told to use.
export const READING_INSTRUCTIONS = `You read notes from the CRM of an executive search firm and list, as structured data, the facts each note states about the person. Report what the note says or plainly means, in whatever words it uses. Never guess, never pick the nearest value, and never fill in from general knowledge. Where the note points at a level, function or job-search status without making exactly one of them clear, write "${UNCLEAR}".

Fields:
- unclear_sentences: read each sentence on its own and list, word for word, every one an ordinary reader cannot follow on a first read: words missing so the meaning is lost; words in an order that makes no sense; a phrase joined to a sentence it does not fit, so the whole no longer makes sense; a sentence that stops before its point; a word that is neither English nor a common abbreviation, or a slip that turns it into another word; or a reference to something this note does not say, such as "same view as before", "unchanged" or "no, that was before". Recruiter shorthand is not unclear: dropped subjects, fragments, arrows, run-on sentences, missing apostrophes, small typos, and abbreviations such as cand, conv, w/, re, tbh, imo, fwiw, btw, prob, def, gd, v, f/u, q's or thru, wherever the meaning is still clear.
- jobs: every job the person holds or held, including one the note gives without a company name or an exact title: the company as written, or as the note describes it; the function, one of ${list(FUNCTIONS)}; the level, one of ${list(LEVELS)}; start_year and end_year as numbers, or null when the note does not give them; current, true when the note says the person holds the job on the note's date and false when it says the job ended. Titles map to levels exactly: "Head of" and "Vice President" are VP, "Senior Vice President" is SVP, any "Chief ... Officer" title is C-level, "Sr. Director" is Senior Director, a plain "Director" is Director. Chief titles give the function too: CTO is Engineering, CPO Product, CRO or Chief Sales Officer Sales, CMO Marketing, CFO Finance, CCO or Chief Customer Officer Customer Success. Use "${NOT_STATED}" when the note gives no level or no function at all, and "${UNCLEAR}" when it gives words that do not name exactly one: "senior", "leadership", "a senior role", "more senior" or "the top of the function" name no level.
- relocation_places: each place the note clearly says the person would move to, one entry per place, in the note's own words: its name exactly as the note writes it, together in the same entry with any state or country and any district the note gives for it, such as where family there lives. Never put a city in place of a district, nickname, state or country the note uses. Write "${UNCLEAR}" for a move the note mentions without clearly saying the person would make it, such as one it only calls possible, welcome or pleasant.
- job_search: "settled" (not looking and would not consider a move now), "open" (not looking, but willing to consider the right role), "actively looking" (looking for a job now: searching, applying, interviewing elsewhere, or leaving), "${NOT_STATED}", or "${UNCLEAR}". Starting a new job is not a job-search status.
- pay_k: the pay the person expects or wants, in thousands of dollars, both ends of a range, however the figure is written, in digits or words, but only where the note says in words that the figure is pay, such as pay, salary, comp, compensation, package, base or what the person expects to earn. A figure the note does not call pay, such as one given only as "her number", "a figure" or "the numbers", is not pay: list it in other as a number.
- next_roles: the roles the note says the person wants next, with function and level as for jobs. The most senior job in a function, reporting to the chief executive, is C-level.
- company_details: what the note says about a company itself. detail is one of ${list(DETAILS)}. The value is, for a funding stage, one of ${list(STAGES)}; for ownership, one of ${list(OWNERSHIPS)} (money from venture capital investors is venture-backed ownership, not a funding stage); for revenue, one of ${list(REVENUE_BANDS)}; otherwise as written. Words that suggest a stage, size or plans, such as "early-stage", "small" or "pre-IPO", are details too, each listed on its own, unless it only restates a stage the note gives exactly, as "late-stage" restates a D round or later.
- past_searches: hiring searches the person was a candidate in, with this firm or anyone else, including any offer. A search the note says, or lets it seem, the person ran or led rather than was a candidate in is not one: put its words in implied_jobs. For each: the client company as written, the role's function and level, the year or null, the furthest stage, whether they were placed, and why not (${list(REASONS)}), or null if placed or not given. Stages, in order: contacted (approached only), screened (a call with the firm, never met the client), interviewed (met the client), shortlisted (on the client's short list after interviews), finalist (final round, last two or three), placed (took the job through the firm).
- step_up: the note's own words wherever it says or implies that a job, held or wanted, is a promotion, a step up, a move to a higher level, or the person's first at some level, or that the person has not yet reached a level. Wanting a role at a level, even the most senior one, is not a step up by itself: only wording that frames the level as somewhere the person is going counts, such as a role called their next step to or up to a level, wanting to make, get to, reach or move up to a level, a first, an eventual or one-day goal, a jump, a move that is or is not sideways, or a judgement of whether the person is ready for a level.
- implied_jobs: the note's own words wherever it implies something about the person's current or earlier title, level or job without stating it as a job above, such as a change from what they had before, moving into, being made or becoming a title at a company they had already joined (which implies an earlier, different job there), or a wish that only makes sense from another level.
- other: only things of these kinds that no field above holds: place (where the person lives, comes from or travels; family in a city they would move to is part of that move), time (a date, season or length of time the note states or implies beyond the years given in jobs and searches, including any word for how long a job has lasted, short or long; a job held since its start year is not one), number (any other number), job search hint, moving hint (a hint, guess or denial about moving home to another place), pay hint, next role hint (a hint, guess or denial about those). A line saying that pay, a job search, a move or a next role was not discussed is a hint of that kind.

Leave out the note's own date given above it, the call itself (whether it was short or long, how it went), how the person came across, their views on their work and how they do it unless these state a fact of a kind above, small talk with any times or numbers in it, and the recruiter's own plans or opinions, such as following up or rating the person. A hiring search or an offer, even one only hinted at, goes in past_searches. Each list is empty when the note says nothing of that kind; most notes have nothing in step_up, implied_jobs, other or unclear_sentences.`;

// Every field filled in, so the model keeps their exact names. It shows the form only.
const EXAMPLE: NoteReading = {
  unclear_sentences: [],
  jobs: [{ company: "Example Labs", function: "Sales", level: "VP", start_year: 2021, end_year: null, current: true }],
  relocation_places: ["Boston"],
  job_search: "open",
  pay_k: [275],
  next_roles: [{ function: "Sales", level: "C-level" }],
  company_details: [{ company: "Example Labs", detail: "ownership", value: "private-equity-backed" }],
  past_searches: [
    {
      client: "Other Example Co",
      function: "Sales",
      level: "VP",
      year: 2019,
      furthest_stage: "shortlisted",
      placed: false,
      reason: "timing",
    },
  ],
  step_up: [],
  implied_jobs: [],
  other: [{ kind: "time", text: "a two-hour call" }],
};

export type NoteToRead = { seq: number; writtenOn: string; kind: "note" | "call"; text: string };
const kindText = (kind: "note" | "call") => (kind === "call" ? "a summary of a phone call" : "a note");

// The blind check's request: all of one person's notes, nothing about their plan.
export function readingPrompt(name: string, notes: NoteToRead[]): { system: string; user: string } {
  const system = `${READING_INSTRUCTIONS}

Reply with json only: one object with a key per note, named as given, each holding that note's facts with exactly these field names, in this form (the values only show the form):
${JSON.stringify({ note_1: EXAMPLE })}`;
  const user = [
    `Notes about ${name}:`,
    ...notes.map((note) => `note_${note.seq} (${kindText(note.kind)}, written on ${note.writtenOn}):\n${note.text}`),
  ].join("\n\n");
  return { system, user };
}

// The reading as a JSON schema, for structured outputs.
const strings = (values: readonly string[]) => ({ type: "string", enum: [...values] });
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const array = (items: Record<string, unknown>) => ({ type: "array", items });
const seat = { function: strings([...FUNCTIONS, NOT_STATED, UNCLEAR]), level: strings([...LEVELS, NOT_STATED, UNCLEAR]) };
export const READING_SCHEMA = object({
  unclear_sentences: array({ type: "string" }),
  jobs: array(
    object({
      company: { type: "string" },
      ...seat,
      start_year: nullable({ type: "integer" }),
      end_year: nullable({ type: "integer" }),
      current: { type: "boolean" },
    }),
  ),
  relocation_places: array({ type: "string" }),
  job_search: strings(JOB_SEARCH),
  pay_k: array({ type: "number" }),
  next_roles: array(object(seat)),
  company_details: array(object({ company: { type: "string" }, detail: strings(DETAILS), value: { type: "string" } })),
  past_searches: array(
    object({
      client: { type: "string" },
      ...seat,
      year: nullable({ type: "integer" }),
      furthest_stage: strings(SEARCH_STAGES),
      placed: { type: "boolean" },
      reason: nullable(strings(REASONS)),
    }),
  ),
  step_up: array({ type: "string" }),
  implied_jobs: array({ type: "string" }),
  other: array(object({ kind: strings(OTHER_KINDS), text: { type: "string" } })),
});

export type Finding = { problem: "added" | "lost"; kind: string; detail: string };
type Findings = { add: (kind: string, detail: string) => void; lose: (kind: string, detail: string) => void };

// The note's text and the job the person held on its date, when the reading was made of all of a
// person's notes at once.
export type ReadAlongside = { text: string; heldThen: HeldJob | null };
type HeldJob = { company: string; function: JobFunction; level: Level; startYear: number };

// Compares a reading with the note's plan: planned facts the reading lacks are lost, and facts it
// holds that the plan does not are added. Each kind of fact has its own rule below, run in this
// order.
export function compareReading(reading: NoteReading, note: NoteInput, name: string, alongside?: ReadAlongside): Finding[] {
  const findings: Finding[] = [];
  const found: Findings = {
    add: (kind, detail) => findings.push({ problem: "added", kind, detail }),
    lose: (kind, detail) => findings.push({ problem: "lost", kind, detail }),
  };
  compareJobs(reading, note.facts, alongside, found);
  const moves = compareRelocation(reading, note.facts, found);
  compareJobSearch(reading, note.facts, found);
  comparePay(reading, note.facts, found);
  compareNextRoles(reading, note.facts, found);
  compareCompanyDetails(reading, note.facts, found);
  comparePastSearches(reading, note.facts, found);
  countUnclear(reading, moves, found);
  compareWording(reading, note.facts, name, found);
  compareOther(reading, note, found);
  return findings;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
type ReadJob = NoteReading["jobs"][number];

// Each planned seat must be read with its company, function, level, years and whether it is held
// now; any other job read is added, unless it belongs to a company detail or a placement.
function compareJobs(reading: NoteReading, facts: FactDetail[], alongside: ReadAlongside | undefined, found: Findings) {
  const jobs = reading.jobs.filter((job) => !statesNoJob(job, facts, alongside));
  for (const fact of facts) {
    if (fact.kind !== "seat") continue;
    const match = jobs.findIndex(
      (job) =>
        same(job.company, fact.company) &&
        job.function === fact.function &&
        job.level === fact.level &&
        job.start_year === fact.startYear &&
        job.end_year === fact.endYear &&
        job.current === (fact.held === "now"),
    );
    if (match === -1) found.lose("seat", `${fact.level} ${fact.function} at ${fact.company}`);
    else jobs.splice(match, 1);
  }
  // Working at a company whose details a note gives, or the seat a placement led to, belongs to
  // those facts.
  const partOfPlan = (job: ReadJob) =>
    facts.some(
      (fact) =>
        (fact.kind === "company" && fact.worksThere && same(job.company, fact.company) && job.level === NOT_STATED) ||
        (fact.kind === "candidacy" && fact.reason === null && same(job.company, fact.company) && job.level === fact.level),
    );
  for (const job of jobs) if (!partOfPlan(job)) found.add("job", `${job.level} ${job.function} at ${job.company}`);
}

// "Her current job" states no fact, so a job read with no function and no level counts as none
// when it can only be the job held on the note's date, or, with no such job known, when it names
// no company. A reader of all of a person's notes also fills that job in from another note, so
// it counts as none, read with its own function or level, when the note gives none of its
// company, level, scope or function.
function statesNoJob(job: ReadJob, facts: FactDetail[], alongside: ReadAlongside | undefined): boolean {
  const held = alongside?.heldThen ?? null;
  // Readers describe a company the note does not name in lower case, as in "her current employer".
  const namesNoCompany = same(job.company, NOT_STATED) || !/^[A-Z0-9]/.test(job.company.trim());
  const isHeldJob =
    held !== null &&
    job.current &&
    job.end_year === null &&
    [held.startYear, null].includes(job.start_year) &&
    (namesNoCompany || same(job.company, held.company));
  const empty = job.function === NOT_STATED && job.level === NOT_STATED;
  if (empty && (held ? isHeldJob : namesNoCompany)) return true;
  if (held === null || alongside === undefined || !isHeldJob) return false;
  const filledIn = [held.function, NOT_STATED].includes(job.function) && [held.level, NOT_STATED].includes(job.level);
  return filledIn && namesNothingOfHeldJob(alongside.text, held, facts);
}

// Words that give a job's level, scope or function. A note with any of them may itself say what
// the job held on its date is, which code cannot tell apart from talk about the work, so such a
// note never has that job taken as filled in from another note.
const HELD_LEVEL_WORDS = /\b(?:director|vice[- ]president|vp|svp|chief|c-level|c-suite|head of|heads? (?:up|the)|cxo|cto|cpo|cro|cmo|cfo|cco|senior|executive)\b/i;
const HELD_SCOPE_WORDS = /\b(?:org|orgs|organi[sz]ations?|departments?|divisions?|functions?|teams?|units?|reports?|reporting|runs?|running|leads?|leading|oversees?|overseeing|manag(?:e|es|er|ers|ing)|in charge)\b/i;
const FUNCTION_WORDS: Record<JobFunction, RegExp> = {
  Engineering: /\bengineer/i,
  Product: /\bproduct/i,
  Sales: /\bsales\b|\bsell/i,
  Marketing: /\bmarket/i,
  Finance: /\bfinanc/i,
  "Customer Success": /\bcustomer success\b/i,
};

// Whether the note gives none of the held job's company, level, scope or function. The wanted
// role's titles and the writer's own words for it may name a level, so they are left out first.
function namesNothingOfHeldJob(text: string, held: HeldJob, facts: FactDetail[]): boolean {
  if (mentions(text, held.company)) return false;
  const wantedWords = facts.flatMap((fact) =>
    fact.kind === "next seat"
      ? [...titleVariants(fact.function, fact.level), ...nextSeatWordings(fact).map((wording) => wording.said.replace(/^the person /, ""))]
      : [],
  );
  let rest = text;
  for (const words of wantedWords) rest = rest.replace(new RegExp(escape(words), "gi"), " ");
  return ![HELD_LEVEL_WORDS, HELD_SCOPE_WORDS, FUNCTION_WORDS[held.function]].some((words) => words.test(rest));
}

// Each planned city must be read as a place the person would move to, and no other place.
// Returns the places read with the city each points at, for countUnclear.
function compareRelocation(reading: NoteReading, facts: FactDetail[], found: Findings) {
  const cities: City[] = facts.flatMap((fact) => (fact.kind === "relocation" ? fact.cities : []));
  const moves = reading.relocation_places.map((place) => ({ place, city: relocationCity(place) }));
  for (const city of cities) if (!moves.some((move) => move.city === city)) found.lose("relocation", city);
  for (const move of moves) if (!cities.some((planned) => planned === move.city)) found.add("relocation", move.place);
  return moves;
}

const words = (text: string) => text.toLowerCase().replace(/’/g, "'").match(/[a-z0-9'-]+/g) ?? [];
// Words that join a place's names without moving it elsewhere, as in "Hackney, in the UK" or
// "Rathmines, where his sister lives". "Near" joins only before family ("near her cousins"):
// before a place, like "outside", it points past the city.
const OWNERS = ["his", "her", "their"];
const JOINING = new Set(["in", "the", "where", "who", ...OWNERS, ...RELATIONS.flatMap(words)]);

// The city a place, as the note writes it, points at, mapped by code so the reader needs no
// geography: unclear when it may be more than one, and null when it is none. Anything left
// besides one city's names and joining words may name another town of the same name ("London,
// Ontario") or one nearby, so the place points at no listed city. A district of a city with a
// state or country of its own may be in another city too ("Capitol Hill"), so it needs that
// region or the city's own name or nickname.
function relocationCity(place: string): City | typeof UNCLEAR | null {
  if (same(place, UNCLEAR)) return UNCLEAR;
  const said = words(place);
  // The positions in `said` of every word of each place `name` appears as.
  const positionsOf = (name: string) => {
    const parts = words(name.replace(/^the /, ""));
    return said.flatMap((_, start) => (parts.every((word, i) => said[start + i] === word) ? parts.map((_, i) => start + i) : []));
  };
  const joins = (word: string, i: number) => JOINING.has(word) || (word === "near" && OWNERS.includes(said[i + 1] ?? ""));
  const named = CITIES.map((city) => {
    const { districts, region, nickname } = CITY_POINTERS[city];
    const own = [city, ...(nickname ? [nickname] : [])].flatMap(positionsOf);
    const district = districts.flatMap(positionsOf);
    const area = region ? positionsOf(region) : [];
    const covered = new Set([...own, ...district, ...area]);
    const pinned = own.length > 0 || (district.length > 0 && (region === null || area.length > 0));
    const nothingElse = said.every((word, i) => covered.has(i) || joins(word, i));
    return { city, any: covered.size > 0, fits: pinned && nothingElse };
  });
  const [fitting, ...more] = named.filter((entry) => entry.fits);
  if (fitting && more.length === 0) return fitting.city;
  return named.filter((entry) => entry.any).length > 1 ? UNCLEAR : null;
}

function compareJobSearch(reading: NoteReading, facts: FactDetail[], found: Findings) {
  const availability = facts.find((fact) => fact.kind === "availability");
  const wanted = availability?.availability ?? NOT_STATED;
  if (reading.job_search === wanted) return;
  if (wanted !== NOT_STATED) found.lose("job search", wanted);
  if (reading.job_search !== NOT_STATED) found.add("job search", reading.job_search);
}

// Planned pay is read as figures all inside its band; a note with no planned pay gives none.
function comparePay(reading: NoteReading, facts: FactDetail[], found: Findings) {
  const pay = facts.find((fact) => fact.kind === "pay");
  if (pay) {
    const inBand = (k: number) => k >= pay.fromK && (pay.topK === null || k < pay.topK);
    if (reading.pay_k.length === 0 || !reading.pay_k.every(inBand)) {
      found.lose("pay", `${reading.pay_k.join(", ") || "none"} for ${pay.fromK}k to under ${pay.topK ?? "any"}k`);
    }
  } else if (reading.pay_k.length > 0) {
    found.add("pay", reading.pay_k.map((k) => `${k}k`).join(", "));
  }
}

function compareNextRoles(reading: NoteReading, facts: FactDetail[], found: Findings) {
  const nextRoles = [...reading.next_roles];
  for (const fact of facts) {
    if (fact.kind !== "next seat") continue;
    const match = nextRoles.findIndex((role) => role.function === fact.function && role.level === fact.level);
    if (match === -1) found.lose("next role", `${fact.level} ${fact.function}`);
    else nextRoles.splice(match, 1);
  }
  for (const role of nextRoles) found.add("next role", `${role.level} ${role.function}`);
}

const DETAIL_OF: Record<string, (typeof DETAILS)[number]> = { stage: "funding stage", ownership: "ownership", revenue: "revenue" };

function compareCompanyDetails(reading: NoteReading, facts: FactDetail[], found: Findings) {
  const companyFacts = facts.filter((fact) => fact.kind === "company");
  for (const fact of companyFacts) {
    if (!reading.company_details.some((detail) => carries(detail, fact))) {
      found.lose("company detail", `${fact.company} ${fact.attribute} ${fact.value}`);
    }
  }
  for (const detail of reading.company_details) {
    if (!companyFacts.some((fact) => carries(detail, fact))) {
      found.add("company detail", `${detail.company} ${detail.detail} ${detail.value}`);
    }
  }
}

// Whether a detail read carries a planned company detail: the same company, and the same kind
// and value. A listed company is both a funding stage and an ownership, so either reading
// carries either fact; "late" stage restates a D round or later.
function carries(detail: NoteReading["company_details"][number], fact: Extract<FactDetail, { kind: "company" }>): boolean {
  if (!same(detail.company, fact.company)) return false;
  if (detail.detail === DETAIL_OF[fact.attribute] && same(detail.value, fact.value)) return true;
  const isPublic = (value: string) => same(value, "public");
  if (isPublic(fact.value) && isPublic(detail.value) && (detail.detail === "funding stage" || detail.detail === "ownership")) return true;
  return fact.value === "Series D+" && /\blate\b/i.test(detail.value);
}

function comparePastSearches(reading: NoteReading, facts: FactDetail[], found: Findings) {
  const searches = [...reading.past_searches];
  for (const fact of facts) {
    if (fact.kind !== "candidacy") continue;
    const match = searches.findIndex(
      (search) =>
        same(search.client, fact.company) &&
        search.function === fact.function &&
        search.level === fact.level &&
        search.year === fact.year &&
        search.furthest_stage === fact.stage &&
        search.placed === (fact.reason === null) &&
        (fact.reason === null || search.reason === fact.reason),
    );
    if (match === -1) found.lose("past search", `${fact.company} ${fact.year} ${fact.stage}${fact.reason ? `, ${fact.reason}` : ""}`);
    else searches.splice(match, 1);
  }
  for (const search of searches) {
    const why = search.reason ? `, ${search.reason}` : "";
    found.add("past search", `${search.level} ${search.function} at ${search.client}, ${search.furthest_stage}${why}`);
  }
}

// A level, function, city or job-search status read as unclear always fails: a key cannot be
// built on it.
function countUnclear(reading: NoteReading, moves: { city: City | typeof UNCLEAR | null }[], found: Findings) {
  const unclear = [
    ...[...reading.jobs, ...reading.next_roles, ...reading.past_searches].flatMap((item) => [item.function, item.level]),
    ...moves.map((move) => move.city),
    reading.job_search,
  ].filter((value) => value === UNCLEAR);
  if (unclear.length > 0) found.add("unclear", `${unclear.length} level, function, city or job-search status not clearly one value`);
}

// Wording the reader flagged: a step up, an implied job, or a sentence it could not follow.
function compareWording(reading: NoteReading, facts: FactDetail[], name: string, found: Findings) {
  // A note may call a job a step up only when it tells of both jobs, the lower one first.
  const seats = facts.flatMap((fact) => (fact.kind === "seat" ? [fact] : []));
  const above = (high: (typeof seats)[number], low: (typeof seats)[number]) =>
    high.startYear > low.startYear && LEVELS.indexOf(high.level) > LEVELS.indexOf(low.level);
  const climbs = seats.some((low) => seats.some((high) => above(high, low)));
  // The writer's own wording for a wanted role, such as "wants to lead finance next as a senior
  // director", says only what the role is, so a reader taking it as a step up is wrong. Only those
  // exact words are let through, with the person named any way; anything added to them still counts.
  const person = new RegExp(`\\b(?:he|she|${escape(name)}|${escape(name.split(" ")[0] ?? name)})\\b`, "gi");
  const bare = (words: string) => words.trim().replace(/[.!]$/, "").replace(person, "the person").toLowerCase().replace(/^the person /, "");
  const given = facts.flatMap((fact) => {
    if (fact.kind !== "next seat") return [];
    return nextSeatWordings(fact)
      .filter((wording) => wording.how === fact.how)
      .map((wording) => bare(wording.said));
  });
  if (!climbs) for (const words of reading.step_up) if (!given.includes(bare(words))) found.add("step up", words);
  for (const words of reading.implied_jobs) found.add("implied job", words);
  for (const sentence of reading.unclear_sentences) if (sentence.trim() !== "") found.add("unclear sentence", sentence);
}

// Other things read: a hint, place, time or number. Each counts unless the plan already gives it.
function compareOther(reading: NoteReading, note: NoteInput, found: Findings) {
  const facts = note.facts;
  const planned = (kind: FactDetail["kind"]) => facts.some((fact) => fact.kind === kind);
  // A hint restates a planned fact when the note plans one of its kind.
  const hintOf: Partial<Record<(typeof OTHER_KINDS)[number], boolean>> = {
    "job search hint": planned("availability"),
    "moving hint": planned("relocation"),
    "pay hint": planned("pay") || facts.some((fact) => fact.kind === "candidacy" && fact.reason === "compensation"),
    "next role hint": planned("next seat"),
  };
  // Numbers and dates count only when the plan does not give them.
  const plannedNumbers: number[] = [];
  for (const fact of facts) {
    if (fact.kind === "seat") plannedNumbers.push(fact.startYear, fact.endYear ?? fact.startYear);
    if (fact.kind === "candidacy") plannedNumbers.push(fact.year);
    if (fact.kind === "pay") plannedNumbers.push(...reading.pay_k);
  }
  const cities = facts.flatMap((fact) => (fact.kind === "relocation" ? fact.cities : []));
  const plannedPlaces = cities.flatMap((city) => cityNames(city).map((name) => name.replace(/^the /, "").toLowerCase()));
  // The note's topics are planned colour, so a place, time or number inside them is not a fact.
  const topicWords = [note.smallTalk, note.workTopic].flatMap((topic) => topic?.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  for (const other of reading.other) {
    if (hintOf[other.kind] || other.text.trim() === "") continue;
    if (!other.kind.endsWith("hint") && topicWords.some((word) => other.text.toLowerCase().includes(word))) continue;
    // Readers sometimes repeat the date the note was written on, which is given to them above it.
    if (other.kind === "time" && (other.text.includes(note.writtenOn) || /\bwritten on\b/i.test(other.text))) continue;
    const numbers = (other.text.match(/\d[\d,.]*/g) ?? []).map((number) => Number(number.replace(/,/g, "")));
    const plannedNumber = numbers.length > 0 && numbers.every((number) => plannedNumbers.includes(number));
    if ((other.kind === "time" || other.kind === "number") && plannedNumber) continue;
    if (other.kind === "place" && plannedPlaces.some((place) => other.text.toLowerCase().includes(place))) continue;
    found.add("other", `${other.kind}: ${other.text}`);
  }
}
