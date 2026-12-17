import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import { z } from "zod";
import type { PipelineDatabase } from "./db";
import { FIRM_YEAR } from "./facts";
import type { Criterion } from "./funnel-criteria";
import { LostRequestError, sendWithRetry } from "./http";
import { jevCostUsd } from "./prices";
import { paidCall, type Job, type Ledger } from "./spend";
import { readRecords, type VisibleRecord } from "./visible-record";

// Jev 1.16, TypeSafe's small yes-or-no decision model, as the judge check and the test run ask it
// (docs/jev-check.md). Jev reads one person's record as JSON (their "state") and answers each
// question alone with the chance that the answer is yes. Questions written by Claude Sonnet 5.5
// ask about one job or about the whole record; code compares years and combines the answers.

export const JEV_MODEL = "jev-1.16.0";
// An answer of at least this is a yes.
export const THRESHOLD = 0.5;

// One job the person holds or held, as code sees it: its years are for code only, never sent to Jev.
export type JobItem = { startYear: number; endYear: number | null };
export type JevState = {
  headline: string;
  location: string;
  jobs: Record<string, unknown>[];
  notes: { written_on: string; kind: string; text: string }[];
  past_searches: string[];
};
// items and state.jobs are in the same order, newest first, so jobs[i] is items[i].
export type PersonState = { state: JevState; items: JobItem[] };

type Company = PipelineDatabase["visible.company"];

const companyRecord = (company: Company) =>
  Object.fromEntries(
    Object.entries({
      industry: company.industry,
      funding_stage: company.stage,
      ownership: company.ownership,
      revenue: company.revenue,
      head_count: company.headcount === null ? null : `${company.headcount} people`,
      headquarters: company.hq,
    }).filter(([, value]) => value !== null),
  );

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = (text: string, name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, "u").test(text);
const YEAR = /\b((?:19|20)\d{2})\b/;

// Builds each person's state from the visible record only: the profile's jobs from the CRM's work
// history with the company's CRM record beside each, plus a job for every company a note names that
// the work history lacks, unless one of the person's past-search lines names it in a search they
// were not placed in (the funnel's own rule for note jobs, src/lib/funnel.ts). A note job is the
// newest; it starts in the year its note gives, else the note's year, and the profile's job marked
// present ends when the first note job starts. Notes that name a job's company sit beside that job,
// so a detail only a note gives is next to the job it is about.
export async function readStates(pipeline: Kysely<PipelineDatabase>, personIds: number[]): Promise<Map<number, PersonState>> {
  const unique = [...new Set(personIds)];
  const states = new Map<number, PersonState>();
  if (unique.length === 0) return states;
  const records = new Map<number, VisibleRecord>();
  for (let i = 0; i < unique.length; i += 500) {
    for (const [id, record] of await readRecords(pipeline, unique.slice(i, i + 500))) records.set(id, record);
  }
  const [companies, history, people] = await Promise.all([
    pipeline.selectFrom("visible.company").selectAll().execute(),
    pipeline.selectFrom("visible.work_history").selectAll().where("person_id", "in", unique).orderBy("person_id").orderBy("seq").execute(),
    pipeline.selectFrom("visible.person").select(["id", "location"]).where("id", "in", unique).execute(),
  ]);
  const companyById = new Map(companies.map((company) => [company.id, company]));
  const companyByName = new Map(companies.map((company) => [company.name, company]));
  const locationOf = new Map(people.map((person) => [person.id, person.location]));

  for (const personId of unique) {
    const record = records.get(personId);
    const location = locationOf.get(personId);
    if (!record || location === undefined) throw new Error(`Person ${personId} has no visible record`);
    const notes = record.parts.flatMap((part) =>
      part.evidence.kind === "note"
        ? [{ date: part.evidence.date, kind: part.heading.startsWith("a call summary") ? "call summary" : "recruiter's note", text: part.text }]
        : [],
    );
    const pastSearches = record.parts.filter((part) => part.evidence.kind === "past_search").map((part) => part.text);
    const notesNaming = (name: string) => notes.filter((note) => names(note.text, name)).map((note) => `(${note.date}) ${note.text}`);

    const profileJobs = history
      .filter((row) => row.person_id === personId)
      .map((row) => {
        const company = companyById.get(row.company_id);
        if (!company) throw new Error(`Company ${row.company_id} is unknown`);
        return { row, company };
      });
    const noteJobs = record.parts
      .flatMap((part) => {
        if (part.evidence.kind !== "company") return [];
        const name = part.evidence.name;
        const company = companyByName.get(name);
        if (!company) throw new Error(`Company ${name} is unknown`);
        const lostSearch = pastSearches.some((line) => line.includes(name) && line.includes("not placed"));
        const first = notes.find((note) => names(note.text, name));
        if (lostSearch || first === undefined) return [];
        // The year in the sentence that names the company ("hired him as CRO in 2024"), else any
        // "since" year in the note, else the note's own year.
        const sentence = first.text.split(/(?<=[.!?])\s+|\n/).find((text) => names(text, name)) ?? "";
        const year = YEAR.exec(sentence.slice(sentence.indexOf(name))) ?? YEAR.exec(sentence) ?? /since (\d{4})/i.exec(first.text);
        const startYear = year?.[1] ? Number(year[1]) : Number(first.date.slice(0, 4));
        return [{ company, note: first, startYear }];
      })
      .sort((a, b) => a.startYear - b.startYear || a.note.date.localeCompare(b.note.date));

    // Note jobs first, newest first, each ending when the next one starts; then the profile's
    // jobs, newest first.
    const items: JobItem[] = [];
    const jobs: Record<string, unknown>[] = [];
    for (const [i, job] of [...noteJobs.entries()].reverse()) {
      items.push({ startYear: job.startYear, endYear: noteJobs[i + 1]?.startYear ?? null });
      jobs.push({
        title: null,
        company: job.company.name,
        company_record: companyRecord(job.company),
        source: `not in the CRM profile; given by a note written on ${job.note.date}`,
        note_text: job.note.text,
        ...(notesNaming(job.company.name).length > 1 ? { notes_naming_company: notesNaming(job.company.name) } : {}),
      });
    }
    const firstNoteStart = noteJobs[0]?.startYear ?? null;
    for (const { row, company } of [...profileJobs].reverse()) {
      const endYear = row.end_year === null && firstNoteStart !== null ? Math.max(firstNoteStart, row.start_year) : row.end_year;
      items.push({ startYear: row.start_year, endYear });
      const naming = notesNaming(company.name);
      jobs.push({
        title: row.title,
        company: company.name,
        company_record: companyRecord(company),
        source: "the CRM profile",
        ...(naming.length > 0 ? { notes_naming_company: naming } : {}),
      });
    }
    const state = {
      headline: record.headline,
      location,
      jobs,
      notes: notes.map((note) => ({ written_on: note.date, kind: note.kind, text: note.text })),
      past_searches: pastSearches,
    };
    states.set(personId, { items, state });
  }
  return states;
}

// Whether a job held over these years meets a years criterion, as seatMeets does with the hidden facts.
export function yearsMeet(criterion: Criterion, item: JobItem): boolean {
  return criterion.value.some((years) => {
    if (years === "current") return item.endYear === null;
    const [from, to] = years.split("-").map(Number);
    return from !== undefined && to !== undefined && item.startYear <= to && (item.endYear ?? FIRM_YEAR) >= from;
  });
}

const JOB_FIELDS = new Set<Criterion["field"]>(["years", "function", "level", "industry", "funding_stage", "ownership", "revenue", "headcount", "headquarters"]);
export const isJobCriterion = (criterion: Criterion) => criterion.kind === "structured" && JOB_FIELDS.has(criterion.field);

// One question with what counts as yes and as no. criterion counts from 1.
const Question = z.object({ question: z.string().min(1), true: z.string(), false: z.string() });
type Question = z.infer<typeof Question>;
export const QuestionSet = z.object({
  // One per job criterion other than years, asked of each job, `jobs[{i}]`.
  job_questions: z.array(Question.extend({ criterion: z.number().int() })),
  // One per criterion that is not about a job, asked of the whole record.
  record_questions: z.array(Question.extend({ criterion: z.number().int() })),
  // One question joining every job criterion other than years, asked of each job, or null when
  // there is none. It is sent with the others, as it was when the published numbers were made,
  // but never scored: each question is answered alone, so it changes no other answer.
  grouped_job_question: Question.nullable(),
});
export type QuestionSet = z.infer<typeof QuestionSet>;
// A frozen file: each search's questions, by the search's id, and the model that wrote them.
export const FrozenQuestions = z.object({ model: z.string(), effort: z.string(), frozenAt: z.string(), searches: z.record(z.string(), QuestionSet) });

type JevQuestion = { type: "noul"; instructions: string; criteria?: { true: string; false: string } };

// Every question of one person's request, keyed as the answers come back: a<criterion>_j<job>,
// b_j<job> for the grouped question and r<criterion>. {i} becomes the job's number.
export function requestQuestions(set: QuestionSet, jobCount: number): Record<string, JevQuestion> {
  const ask = (asked: Question, job: number | null): JevQuestion => {
    const fill = (text: string) => (job === null ? text : text.replaceAll("{i}", String(job)));
    const described = asked.true.trim() !== "" || asked.false.trim() !== "";
    return { type: "noul", instructions: fill(asked.question), ...(described ? { criteria: { true: fill(asked.true), false: fill(asked.false) } } : {}) };
  };
  const questions: Record<string, JevQuestion> = {};
  for (let job = 0; job < jobCount; job++) {
    for (const asked of set.job_questions) questions[`a${asked.criterion}_j${job}`] = ask(asked, job);
    if (set.grouped_job_question) questions[`b_j${job}`] = ask(set.grouped_job_question, job);
  }
  for (const asked of set.record_questions) questions[`r${asked.criterion}`] = ask(asked, null);
  return questions;
}

// The answers by key, from 0 to 1: Jev's chances, or another model's yes as 1 and no as 0.
export type Answers = Record<string, number>;

function yes(answers: Answers, key: string): boolean {
  const value = answers[key];
  if (value === undefined) throw new Error(`No answer for ${key}`);
  return value >= THRESHOLD;
}

// Whether job number i meets criterion number k (from 0): code compares the years, the answers
// say the rest.
function jobMeets(criteria: Criterion[], items: JobItem[], answers: Answers, k: number, i: number): boolean {
  const criterion = criteria[k];
  const item = items[i];
  if (!criterion || !item) throw new Error(`Criterion ${k + 1} or job ${i} is out of range`);
  return criterion.field === "years" ? yearsMeet(criterion, item) : yes(answers, `a${k + 1}_j${i}`);
}

const mustHaveJobCriteria = (criteria: Criterion[]) => criteria.flatMap((criterion, k) => (isJobCriterion(criterion) && criterion.mustHave ? [k] : []));

// Each criterion's verdict, judged as the truth is (criteriaTruth): the job criteria against the
// jobs that meet every must-have job criterion, or, when none does, the jobs that meet the most of
// them, where a criterion those closest jobs disagree on fails.
export function verdicts(criteria: Criterion[], items: JobItem[], answers: Answers): boolean[] {
  const mustKs = mustHaveJobCriteria(criteria);
  const met = (i: number) => mustKs.filter((k) => jobMeets(criteria, items, answers, k, i)).length;
  const most = Math.max(0, ...items.map((_, i) => met(i)));
  const full = items.flatMap((_, i) => (met(i) === mustKs.length ? [i] : []));
  const closest = items.flatMap((_, i) => (met(i) === most ? [i] : []));
  return criteria.map((criterion, k) => {
    if (!isJobCriterion(criterion)) return yes(answers, `r${k + 1}`);
    if (full.length > 0) return full.some((i) => jobMeets(criteria, items, answers, k, i));
    return closest.length > 0 && closest.every((i) => jobMeets(criteria, items, answers, k, i));
  });
}

// Whether a search takes the person: one job meets every must-have job criterion, and every
// must-have criterion that is not about a job is a yes.
export function accepts(criteria: Criterion[], items: JobItem[], answers: Answers): boolean {
  const mustKs = mustHaveJobCriteria(criteria);
  const record = criteria.every((criterion, k) => isJobCriterion(criterion) || !criterion.mustHave || yes(answers, `r${k + 1}`));
  return record && (mustKs.length === 0 || items.some((_, i) => mustKs.every((k) => jobMeets(criteria, items, answers, k, i))));
}

// One person's request to Jev. A saved reply keeps the request's hash, so it is used only for the
// same request.
export const jevBody = (person: PersonState, set: QuestionSet) =>
  JSON.stringify({ model: JEV_MODEL, state: person.state, questions: requestQuestions(set, person.items.length) });
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// A reply as saved: ok when every question has an answer. A request that got no answer is saved
// as not ok, with no answers, and is asked again on the next run.
export const SavedJev = z.object({
  id: z.string(),
  ok: z.boolean(),
  problem: z.string().nullable(),
  model: z.string().nullable(),
  answers: z.record(z.string(), z.number()).nullable(),
  inputTokens: z.number(),
  costUsd: z.number(),
  latencyMs: z.number().nullable(),
  requestHash: z.string(),
  raw: z.unknown(),
});
export type SavedJev = z.infer<typeof SavedJev>;

const JevReply = z.object({
  model: z.string(),
  answers: z.record(z.string(), z.object({ type: z.literal("noul"), noul: z.number() })),
  usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }),
});

const JEV_URL = "https://api.typesafe.ai/v1/systemone";
const JEV_TIMEOUT_MS = 60_000;

export type JevDeps = { fetch: typeof globalThis.fetch; apiKey: string; ledger: Ledger; job: Job };

// Asks Jev one request, held in the spend ledger at its most before it starts: a token is never
// shorter than one byte, so the body's bytes bound the input tokens, and output is free. A request
// that gets no answer is not ok and counts at its most. An error answer would come again for
// every request, so it is thrown.
export async function askJev(deps: JevDeps, id: string, body: string): Promise<SavedJev> {
  const maxCostUsd = jevCostUsd(Buffer.byteLength(body, "utf8"));
  const questionKeys = z.object({ questions: z.record(z.string(), z.unknown()) }).parse(JSON.parse(body)).questions;
  const empty = { id, ok: false, model: null, answers: null, inputTokens: 0, costUsd: maxCostUsd, latencyMs: null, requestHash: sha256(body), raw: null };
  return paidCall(deps.ledger, deps.job, { provider: "typesafe", model: JEV_MODEL, maxCostUsd }, async () => {
    const started = performance.now();
    let response: Awaited<ReturnType<typeof sendWithRetry>>;
    try {
      response = await sendWithRetry(deps.fetch, JEV_URL, { authorization: `Bearer ${deps.apiKey}` }, body, {
        retries: 6,
        retryOn: (status) => status === 429 || status === 529 || status >= 500,
        timeoutMs: JEV_TIMEOUT_MS,
      });
    } catch (error) {
      if (!(error instanceof LostRequestError)) throw error;
      return { value: { ...empty, problem: error.message }, costUsd: maxCostUsd };
    }
    if (response.status !== 200) throw new Error(`TypeSafe answered HTTP ${response.status}: ${response.text.slice(0, 300)}`);
    let raw: unknown;
    try {
      raw = JSON.parse(response.text);
    } catch (error) {
      throw new Error(`TypeSafe's answer is not JSON: ${response.text.slice(0, 300)}`, { cause: error });
    }
    const reply = JevReply.safeParse(raw);
    if (!reply.success) throw new Error(`TypeSafe's answer is not a reply: ${response.text.slice(0, 300)}`);
    const missing = Object.keys(questionKeys).filter((key) => reply.data.answers[key] === undefined);
    const costUsd = jevCostUsd(reply.data.usage.input_tokens);
    const saved: SavedJev = {
      ...empty,
      ok: missing.length === 0,
      problem: missing.length === 0 ? null : `no answer for ${missing.join(", ")}`,
      model: reply.data.model,
      answers: Object.fromEntries(Object.entries(reply.data.answers).map(([key, answer]) => [key, answer.noul])),
      inputTokens: reply.data.usage.input_tokens,
      costUsd,
      latencyMs: performance.now() - started - response.rateLimitedMs,
      raw,
    };
    return { value: saved, costUsd };
  });
}
