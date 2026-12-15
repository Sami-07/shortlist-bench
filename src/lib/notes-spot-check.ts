import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { z } from "zod";
import type { Database } from "./db";
import { CITIES, SEARCH_STAGES } from "./facts";
import { CITY_ALIASES, type FactDetail, type NoteInput } from "./notes";
import { detailStated, mentions, titleIn } from "./notes-scan";
import { anthropicCostUsd } from "./prices";
import { BudgetExceededError, paidCall, type Job } from "./spend";

export const SPOT_CHECK_MODEL = "claude-haiku-5-5";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2026-10-21";
const MAX_REPLY_TOKENS = 1024;
// Structured outputs add a system prompt of their own, of unpublished size, to every request.
const SCHEMA_PROMPT_ALLOWANCE = 2000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_RETRIES = 6;
const CONCURRENCY = 4;
const JOB_SEARCH = ["not stated", "settled, not looking", "open to the right role", "actively looking"] as const;
const OTHER_KINDS = [
  "date or length of time",
  "place",
  "promotion or level",
  "other number",
  "hint about job search",
  "hint about moving",
  "hint about pay",
  "hint about next role",
  "hint about a company",
  "hint about a search",
] as const;

export const SpotReading = z.object({
  jobs: z.array(z.object({ title: z.string(), company: z.string(), years: z.array(z.number()), held_on_note_date: z.boolean() })),
  relocation_places: z.array(z.string()),
  job_search: z.enum(JOB_SEARCH),
  pay_figures_k: z.array(z.number()),
  next_roles: z.array(z.string()),
  company_details: z.array(z.object({ company: z.string(), detail: z.string() })),
  past_searches: z.array(
    z.object({ role: z.string(), client: z.string(), year: z.number().nullable(), furthest_stage: z.enum(SEARCH_STAGES), placed: z.boolean() }),
  ),
  other_facts: z.array(z.object({ kind: z.enum(OTHER_KINDS), text: z.string() })),
});
export type SpotReading = z.infer<typeof SpotReading>;

const strings = { type: "array", items: { type: "string" } };
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const READING_SCHEMA = object({
  jobs: {
    type: "array",
    items: object({
      title: { type: "string" },
      company: { type: "string" },
      years: { type: "array", items: { type: "integer" } },
      held_on_note_date: { type: "boolean" },
    }),
  },
  relocation_places: strings,
  job_search: { type: "string", enum: [...JOB_SEARCH] },
  pay_figures_k: { type: "array", items: { type: "number" } },
  next_roles: strings,
  company_details: { type: "array", items: object({ company: { type: "string" }, detail: { type: "string" } }) },
  past_searches: {
    type: "array",
    items: object({
      role: { type: "string" },
      client: { type: "string" },
      year: { type: ["integer", "null"] },
      furthest_stage: { type: "string", enum: [...SEARCH_STAGES] },
      placed: { type: "boolean" },
    }),
  },
  other_facts: { type: "array", items: object({ kind: { type: "string", enum: [...OTHER_KINDS] }, text: { type: "string" } }) },
});

const SYSTEM_PROMPT = `You read one CRM note from an executive search firm and list the facts it states about the person and the companies in it. Report only what the note says or plainly implies; never guess or fill in from general knowledge.

- jobs: every job the person holds or held, with the title and company as written, any years given, and whether it is their job on the note's date.
- relocation_places: places the note says the person would move or relocate to. Places only mentioned in passing do not count.
- job_search: the person's job search as the note gives it, or "not stated". "open to the right role" means open to a conversation without job hunting.
- pay_figures_k: every amount the note gives as the person's expected or current pay, in thousands of dollars, both ends of a range.
- next_roles: roles the note says the person wants next.
- company_details: what the note says about a company itself, such as funding stage, ownership, investors, revenue, size, headcount, industry, product or growth.
- past_searches: hiring searches the person was part of, with our firm or another: the role, the client company, the year, the furthest stage reached, and whether they were placed.
- other_facts: only facts of these kinds that no field above holds: a date, year, season or length of time in the text (such as "a 15-minute call" or "next quarter"); where the person lives, comes from or travels; a promotion or a step up; any other number; and any hint, guess or denial about job search, moving, pay, next role, a company or a search (such as "keeps an ear to the ground" or "comp not discussed").

Never list in other_facts a fact a field above already holds, the date given above the note, the person's manner or impressions of them, the recruiter's own follow-up plans (such as "f/u if something fits" or "keep on file"), how long or short the call was without a number, or small talk (pets, family, food, hobbies, weather). Each list is empty when the note says nothing of that kind; most notes have no other_facts.`;

// A note as the product stores it, for the spot check to read.
export type SpotNote = { personId: number; seq: number; name: string; writtenOn: string; kind: "note" | "call"; text: string };
export type SpotResult = { note: SpotNote; reading: SpotReading; costUsd: number };
export type SpotCheckDeps = { db: Kysely<Database>; fetch: typeof globalThis.fetch; apiKey: string; cacheDir: string; job: Job; sleep?: (ms: number) => Promise<void> };

const MessageReply = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  stop_reason: z.string().nullable(),
  usage: z.object({
    input_tokens: z.number(),
    output_tokens: z.number(),
    cache_creation_input_tokens: z.number().nullish(),
    cache_read_input_tokens: z.number().nullish(),
  }),
});
const Cached = z.object({ reading: SpotReading, costUsd: z.number() });

// Reads each note once with Haiku, which sees the note and never its plan. Readings are kept on
// disk by the note's text, so a rerun pays only for notes it has not read. A failed note is
// reported and the rest go on; running out of budget stops the run.
export async function runSpotCheck(deps: SpotCheckDeps, notes: SpotNote[]): Promise<SpotResult[]> {
  await mkdir(deps.cacheDir, { recursive: true });
  const results: SpotResult[] = [];
  const failures: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < notes.length) {
      const note = notes[next++];
      if (!note) return;
      try {
        results.push(await readNote(deps, note));
      } catch (error) {
        if (error instanceof BudgetExceededError) throw error;
        failures.push(`person ${note.personId} note ${note.seq}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  for (const failure of failures) deps.job.log(`[${deps.job.name}] could not read ${failure}`);
  const order = (result: SpotResult) => result.note.personId * 100 + result.note.seq;
  return results.sort((a, b) => order(a) - order(b));
}

async function readNote(deps: SpotCheckDeps, note: SpotNote): Promise<SpotResult> {
  const user = `A ${note.kind === "call" ? "summary of a phone call" : "note"} about ${note.name}, written on ${note.writtenOn}:\n\n${note.text}`;
  const key = createHash("sha256").update(JSON.stringify([SPOT_CHECK_MODEL, SYSTEM_PROMPT, READING_SCHEMA, user])).digest("hex").slice(0, 16);
  const path = join(deps.cacheDir, `${note.personId}-${note.seq}-${key}.json`);
  const cached = await readFile(path, "utf8").then(
    (text) => Cached.parse(JSON.parse(text)),
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (cached) return { note, ...cached };

  const body = {
    model: SPOT_CHECK_MODEL,
    max_tokens: MAX_REPLY_TOKENS,
    thinking: { type: "disabled" },
    output_config: { effort: "low", format: { type: "json_schema", schema: READING_SCHEMA } },
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: user }],
  };
  const sent = JSON.stringify(body);
  // A token is never shorter than one byte, so the request's bytes bound its input tokens.
  const inputBound = Buffer.byteLength(sent, "utf8") + SCHEMA_PROMPT_ALLOWANCE;
  const maxCostUsd = anthropicCostUsd(SPOT_CHECK_MODEL, { input_tokens: inputBound, output_tokens: MAX_REPLY_TOKENS }, "standard");
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const result = await paidCall(deps.db, deps.job, { provider: "anthropic", model: SPOT_CHECK_MODEL, maxCostUsd }, async () => {
    for (let retry = 0; ; retry++) {
      const response = await deps.fetch(ANTHROPIC_URL, {
        method: "POST",
        headers: { "x-api-key": deps.apiKey, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
        body: sent,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      const text = await response.text();
      if ((response.status === 429 || response.status >= 500) && retry < MAX_RETRIES) {
        const after = Number(response.headers.get("retry-after"));
        await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : 2 ** retry * 1000);
        continue;
      }
      if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
      const message = MessageReply.parse(JSON.parse(text));
      const costUsd = anthropicCostUsd(SPOT_CHECK_MODEL, message.usage, "standard");
      if (message.stop_reason !== "end_turn") throw new Error(`the reading stopped with ${message.stop_reason ?? "no reason"}`);
      const reading = SpotReading.parse(JSON.parse(message.content.find((block) => block.type === "text")?.text ?? ""));
      return { value: { reading, costUsd }, costUsd };
    }
  });
  await writeFile(`${path}.tmp`, JSON.stringify(result));
  await rename(`${path}.tmp`, path);
  return { note, ...result };
}

export type SpotFinding = { problem: "added" | "lost"; kind: string; detail: string };

const placeCity = (place: string) =>
  CITIES.find((city) => [city, ...CITY_ALIASES[city]].some((name) => mentions(place, name.replace(/^the /, "")))) ?? place;
const sameCompany = (written: string, company: string) => written.trim().toLowerCase() === company.toLowerCase();

// Compares what the spot check read in a note with the note's plan: facts it read that the plan
// does not hold were added by the writer, planned facts it did not read were lost.
export function compareReading(reading: SpotReading, note: NoteInput): SpotFinding[] {
  const findings: SpotFinding[] = [];
  const add = (kind: string, detail: string) => findings.push({ problem: "added", kind, detail });
  const lose = (kind: string, detail: string) => findings.push({ problem: "lost", kind, detail });
  const facts = note.facts;

  const jobs = [...reading.jobs];
  for (const fact of facts) {
    if (fact.kind !== "seat") continue;
    const years = fact.held === "before" ? [fact.startYear, fact.endYear] : [fact.startYear];
    const match = jobs.findIndex(
      (job) => sameCompany(job.company, fact.company) && titleIn(job.title, fact.function, fact.level) && years.every((year) => year === null || job.years.includes(year)),
    );
    if (match === -1) lose("seat", `${fact.level} ${fact.function} at ${fact.company}`);
    else jobs.splice(match, 1);
  }
  // Naming the employer of a planned company detail, or the seat a planned placement led to, is
  // part of those facts.
  const partOfPlan = (job: SpotReading["jobs"][number]) =>
    facts.some(
      (fact) =>
        (fact.kind === "company" && fact.worksThere && sameCompany(job.company, fact.company) && !/[a-z]{3}/i.test(job.title.replace(/not stated|unknown|n\/a/gi, ""))) ||
        (fact.kind === "candidacy" && fact.reason === null && sameCompany(job.company, fact.company) && titleIn(job.title, fact.function, fact.level)),
    );
  for (const job of jobs) if (!partOfPlan(job)) add("job", `${job.title} at ${job.company}`);

  const relocation = facts.find((fact) => fact.kind === "relocation");
  const planned = new Set<string>(relocation?.cities ?? []);
  const read = new Set(reading.relocation_places.map(placeCity));
  for (const city of planned) if (!read.has(city)) lose("relocation", city);
  for (const place of read) if (!planned.has(place)) add("relocation", place);

  const availability = facts.find((fact) => fact.kind === "availability");
  const plannedSearch = availability ? { settled: "settled, not looking", open: "open to the right role", "actively looking": "actively looking" }[availability.availability] : "not stated";
  if (reading.job_search !== plannedSearch) {
    if (plannedSearch !== "not stated") lose("job search", plannedSearch);
    if (reading.job_search !== "not stated") add("job search", reading.job_search);
  }

  const pay = facts.find((fact) => fact.kind === "pay");
  if (pay) {
    const inBand = (k: number) => k >= pay.fromK && (pay.topK === null || k < pay.topK);
    if (reading.pay_figures_k.length === 0 || !reading.pay_figures_k.every(inBand)) lose("pay", `${reading.pay_figures_k.join(", ") || "none"} for ${pay.fromK}k to ${pay.topK ?? "more"}`);
  } else if (reading.pay_figures_k.length > 0) {
    add("pay", reading.pay_figures_k.map((k) => `${k}k`).join(", "));
  }

  const nextRoles = [...reading.next_roles];
  for (const fact of facts) {
    if (fact.kind !== "next seat") continue;
    const match = nextRoles.findIndex((role) => titleIn(role, fact.function, fact.level));
    if (match === -1) lose("next role", `${fact.level} ${fact.function}`);
    else nextRoles.splice(match, 1);
  }
  for (const role of nextRoles) add("next role", role);

  // One detail the reader lists, such as "publicly listed", can carry two planned facts.
  const companyFacts = facts.filter((fact) => fact.kind === "company");
  const states = (detail: SpotReading["company_details"][number], fact: (typeof companyFacts)[number]) =>
    sameCompany(detail.company, fact.company) && detailStated(detail.detail, fact);
  for (const fact of companyFacts) {
    if (!reading.company_details.some((detail) => states(detail, fact))) lose("company detail", `${fact.company} ${fact.attribute} ${fact.value}`);
  }
  for (const detail of reading.company_details) {
    if (!companyFacts.some((fact) => states(detail, fact))) add("company detail", `${detail.company}: ${detail.detail}`);
  }

  const searches = [...reading.past_searches];
  for (const fact of facts) {
    if (fact.kind !== "candidacy") continue;
    const match = searches.findIndex(
      (search) =>
        sameCompany(search.client, fact.company) &&
        search.furthest_stage === fact.stage &&
        search.placed === (fact.reason === null) &&
        (search.year === null || search.year === fact.year),
    );
    if (match === -1) lose("past search", `${fact.company} ${fact.year} ${fact.stage}`);
    else searches.splice(match, 1);
  }
  for (const search of searches) add("past search", `${search.role} at ${search.client}, ${search.furthest_stage}`);

  // The reader often lists a planned fact again as a hint or a number. A hint counts only when
  // the plan holds no fact of its kind, and a number or date only when the plan does not give it.
  const hintOf: Partial<Record<(typeof OTHER_KINDS)[number], FactDetail["kind"]>> = {
    "hint about job search": "availability",
    "hint about moving": "relocation",
    "hint about pay": "pay",
    "hint about next role": "next seat",
    "hint about a company": "company",
    "hint about a search": "candidacy",
  };
  const plannedNumbers = facts.flatMap((fact) =>
    fact.kind === "seat" ? [fact.startYear, fact.endYear ?? fact.startYear] : fact.kind === "candidacy" ? [fact.year] : [],
  );
  const plannedNumber = (number: number) =>
    plannedNumbers.includes(number) ||
    facts.some((fact) => (fact.kind === "pay" && number >= fact.fromK && (fact.topK === null || number < fact.topK)) || (fact.kind === "company" && fact.value.includes(String(number))));
  for (const other of reading.other_facts) {
    const kind = hintOf[other.kind];
    if (kind && facts.some((fact) => fact.kind === kind)) continue;
    const numbers = (other.text.match(/\d[\d,.]*/g) ?? []).map((number) => Number(number.replace(/,/g, "")));
    if ((other.kind === "date or length of time" || other.kind === "other number") && numbers.length > 0 && numbers.every(plannedNumber)) continue;
    add("other", `${other.kind}: ${other.text}`);
  }
  return findings;
}
