import type { Insertable, Kysely } from "kysely";
import { z } from "zod";
import { answerKey, dataHash, readRun } from "./bench";
import { BRIEFS, type Rule } from "./briefs";
import type { Database, PipelineDatabase, SiteDatabase } from "./db";
import type { Firm } from "./firm";
import { titleVariants } from "./firm-visible";
import { isHardFilter, passHardFilters } from "./funnel";
import type { Criterion } from "./funnel-criteria";
import type { NoteFact } from "./note-plan";
import { testedFacts, type Support, type TestedFact } from "./notes-evidence";
import { CriteriaTruth, EvidenceSource, SearchDetail } from "./search-detail";
import { readRecords, type RecordPart, type VisibleRecord } from "./visible-record";

// How many places of a ranking recall is measured in. A miss is an answer-key person outside them.
const CUTOFF = 100;

// Why a pipeline missed someone. A missed person gets the first reason in this order that the
// saved run and the record prove:
// 1. hard_filter: a funnel's hard filters kept them out of its structured lane, as none of their
//    work-history rows passes them, and its notes lane did not find them either.
// 2. below_cutoff: a funnel's lane found them, but they ended outside the top 100.
// 3. stale_title: the job the brief asks about is their newest, missing from their work history
//    and headline; only a note tells of it.
// 4. note_only: some fact the brief tests is stated only in a note.
// 5. title_variant: every place that writes a title the brief tests, a job's row or a past
//    search's role, writes a variant of it, not the plain one; for a brief that tests the function
//    alone, a variant that drops the function's name.
// 6. no_clear_reason: none of these.
// check_wrong is the reason for someone a full funnel did put in its top 100 but whose criteria
// check failed them on a must-have that is true, so they are not misses by recall.
export const MISS_REASONS = ["hard_filter", "below_cutoff", "stale_title", "note_only", "title_variant", "no_clear_reason", "check_wrong"] as const;
export const MissReason = z.enum(MISS_REASONS);
export type MissReason = z.infer<typeof MissReason>;

// One person a pipeline missed, or a full funnel's check wrongly failed, as the scorer saves it
// with the run, so the site never reads hidden facts. detail is the reason in plain words with what
// proves it; evidence is each piece of the person's visible record that states a fact the brief tests.
export const Miss = z.object({
  personId: z.number(),
  name: z.string(),
  headline: z.string(),
  reason: MissReason,
  detail: z.string(),
  evidence: z.array(z.object({ source: EvidenceSource, text: z.string() })),
});
export type Miss = z.infer<typeof Miss>;

export type MissInput = {
  rule: Rule;
  firm: Firm;
  // The pipeline's saved ranking, best first.
  ranking: number[];
  answerKey: number[];
  // A funnel's saved detail, and for a full funnel the scorer's truth of its checked criteria.
  detail: SearchDetail | null;
  truth: CriteriaTruth | null;
  // The visible records of everyone in the answer key.
  records: Map<number, VisibleRecord>;
  // The answer-key people with a work-history row that passes the funnel's hard filters.
  passHardFilters: Set<number>;
};

type MissRow = Insertable<Database["bench.miss"]>;

// Works out the misses of every search in a finished run and saves them in place of any it had,
// touching no other run. Returns how many it saved.
export async function saveMisses(db: { owner: Kysely<Database>; pipeline: Kysely<PipelineDatabase> }, runId: number, firm: Firm): Promise<number> {
  const rows = await workOutRunMisses(db, runId, firm);
  await db.owner.transaction().execute(async (trx) => {
    await trx.deleteFrom("bench.miss").where("run_id", "=", runId).execute();
    for (let i = 0; i < rows.length; i += 500) await trx.insertInto("bench.miss").values(rows.slice(i, i + 500)).execute();
  });
  return rows.length;
}

// pnpm bench saves the misses once the run itself is saved. A failure is logged with how to try
// again, not thrown, so the bench still says the run is saved and how to publish it. Returns
// whether the misses were saved.
export async function saveMissesAfterRun(
  db: { owner: Kysely<Database>; pipeline: Kysely<PipelineDatabase> },
  runId: number,
  firm: Firm,
  log: (line: string) => void,
): Promise<boolean> {
  try {
    log(`Saved ${await saveMisses(db, runId, firm)} misses with their reasons and evidence.`);
    return true;
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    log(`Run ${runId} is saved, but its misses could not be worked out: ${problem}. Work them out again with: pnpm bench:misses ${runId}`);
    return false;
  }
}

// The misses of every search in a finished run, as rows to save. Free: it reads the saved run, the
// firm's hidden facts and the visible record, which must be the run's own, and calls no provider.
export async function workOutRunMisses(db: { owner: Kysely<Database>; pipeline: Kysely<PipelineDatabase> }, runId: number, firm: Firm): Promise<MissRow[]> {
  const { owner, pipeline } = db;
  const run = await readRun(owner, runId);
  if (!run) throw new Error(`Run ${runId} does not exist`);
  if (run.status !== "finished") throw new Error(`Run ${runId} is ${run.status}, not finished, so it has no misses to work out`);
  const { settings } = run;
  if (settings.firm.seed !== firm.seed || settings.firm.people !== firm.people.length) throw new Error(`Run ${runId} searched another firm than this one`);
  if (settings.data === null || settings.data !== (await dataHash(owner))) {
    throw new Error(`The chunks or embeddings have changed since run ${runId}, or it did not record them, so its misses would quote a record it did not search`);
  }

  const results = await owner
    .selectFrom("bench.result")
    .select(["brief_id", "pipeline", "answer_key_size", "ranked_person_ids", "detail", "criteria_truth"])
    .where("run_id", "=", runId)
    .execute();
  const rows: MissRow[] = [];
  for (const brief of settings.briefs) {
    const rule = BRIEFS.find((known) => known.id === brief.id && known.sentence === brief.sentence)?.rule;
    if (!rule) throw new Error(`Brief ${brief.id} has changed since run ${runId}, or this code does not have it`);
    const key = await answerKey(owner, brief.id, settings.people);
    const records = await readRecords(pipeline, key);
    for (const result of results.filter((row) => row.brief_id === brief.id)) {
      if (result.answer_key_size !== key.length) throw new Error(`The answer key of ${brief.id} has changed since run ${runId}`);
      const detail = result.detail === null ? null : SearchDetail.parse(result.detail);
      const truth = result.criteria_truth === null ? null : CriteriaTruth.parse(result.criteria_truth);
      const passing = detail ? await passHardFilters(pipeline, detail.criteria, key) : new Set<number>();
      const misses = workOutMisses({ rule, firm, ranking: result.ranked_person_ids, answerKey: key, detail, truth, records, passHardFilters: passing });
      rows.push(
        ...misses.map((miss) => ({
          run_id: runId,
          brief_id: brief.id,
          pipeline: result.pipeline,
          person_id: miss.personId,
          reason: miss.reason,
          detail: miss.detail,
          name: miss.name,
          headline: miss.headline,
          evidence: JSON.stringify(miss.evidence),
        })),
      );
    }
  }
  return rows;
}

// The saved misses of one search of a run, through the site's login, by person.
export async function readMisses(site: Kysely<SiteDatabase>, runId: number, briefId: string, pipeline: string): Promise<Miss[]> {
  const rows = await site
    .selectFrom("bench.miss")
    .select(["person_id", "name", "headline", "reason", "detail", "evidence"])
    .where("run_id", "=", runId)
    .where("brief_id", "=", briefId)
    .where("pipeline", "=", pipeline)
    .orderBy("person_id")
    .execute();
  return rows.map((row) => Miss.parse({ personId: row.person_id, name: row.name, headline: row.headline, reason: row.reason, detail: row.detail, evidence: row.evidence }));
}

// The answer-key people the pipeline missed, each with one reason, and for a full funnel the people
// in its top 100 whose check wrongly failed them, in answer-key order.
export function workOutMisses(input: MissInput): Miss[] {
  const { rule, firm, ranking, answerKey, records } = input;
  const top = new Set(ranking.slice(0, CUTOFF));
  return answerKey.flatMap((personId) => {
    const record = records.get(personId);
    if (!record) throw new Error(`Person ${personId} has no visible record`);
    const facts = testedFacts(rule, firm, personId, () => true);
    const unsupported = facts.find((fact) => fact.ways.length === 0);
    if (unsupported) throw new Error(`Person ${personId} is in the answer key, but their record does not support ${unsupported.fact}`);
    const why = top.has(personId) ? checkMistake(input, personId) : missReason(input, personId, facts);
    if (!why) return [];
    // Each fact's first supporting way, as pieces of the record.
    const evidence = dedupe(facts.flatMap((fact) => fact.ways[0] ?? []).map((support) => piece(support, firm, record)));
    return [{ personId, name: record.name, headline: headline(record), ...why, evidence }];
  });
}

type Why = { reason: MissReason; detail: string };
const PLAIN = "No note, stale profile or title variant hides what the brief asks: their record states it plainly.";

function missReason({ rule, firm, detail, passHardFilters }: MissInput, personId: number, facts: TestedFact[]): Why {
  if (detail) {
    const found = (["structured", "notes"] as const).flatMap((lane) => {
      const place = detail.lanes[lane].indexOf(personId) + 1;
      return place > 0 ? [`the ${lane} lane at place ${place}`] : [];
    });
    const filters = detail.criteria.filter(isHardFilter);
    if (found.length === 0 && filters.length > 0 && !passHardFilters.has(personId)) {
      return {
        reason: "hard_filter",
        detail: `None of their work-history rows passes the funnel's hard filters (${filters.map(describe).join(" and ")}), so its structured lane could not return them, and its notes lane did not find them.`,
      };
    }
    if (found.length > 0) return { reason: "below_cutoff", detail: `The funnel found them, in ${found.join(" and in ")}, but ranked them outside its top ${CUTOFF}.` };
  }

  const seatFact = rule.seat ? facts[0] : undefined;
  if (seatFact?.ways.every((way) => way[0]?.kind === "note")) {
    return { reason: "stale_title", detail: "The job the brief asks about is their newest, which is missing from their work history and headline: only a note tells of it." };
  }

  const noteOnly = facts.filter((fact) => fact.ways.every((way) => way.some((support) => support.kind === "note")));
  if (noteOnly.length > 0) {
    const told = noteOnly.flatMap((fact) => fact.ways[0] ?? []).flatMap((support) => (support.kind === "note" ? [noteFactWords(support.fact, firm)] : []));
    return { reason: "note_only", detail: `Only a note states ${[...new Set(told)].join(" and ")}.` };
  }

  // Each place in the record that writes a title the brief tests: a job's row, or the role of a
  // past search. The generator writes a title in its plain form or one of its variants. A brief
  // that tests the function alone is hidden only by a variant that drops the function's name, as
  // "VP, Eng" does; "VP of Engineering" still says it.
  const person = firm.people[personId - 1];
  const visible = firm.visible.people[personId - 1];
  if (!person || !visible) throw new Error(`Person ${personId} is not in the firm`);
  const testsJob = rule.seat?.function !== undefined || rule.seat?.levels !== undefined;
  const jobLevel = rule.seat?.levels !== undefined;
  const testsSearch = rule.candidacy?.search.function !== undefined || rule.candidacy?.search.level !== undefined;
  const searchLevel = rule.candidacy?.search.level !== undefined;
  const titles = facts
    .flatMap((fact) => fact.ways.flat())
    .flatMap((support) => {
      if (support.kind === "row" && testsJob) {
        const held = person.seats[support.seat];
        const row = visible.workHistory[support.seat];
        if (!held || !row) throw new Error(`Person ${personId} has no seat or row ${support.seat + 1}`);
        return [{ what: "job", where: "work history", written: row.title, plain: titleVariants(held.function, held.level)[0], level: jobLevel, jobFunction: held.function }];
      }
      if (support.kind === "past_search" && testsSearch) {
        const search = firm.searches.find((known) => known.id === support.searchId);
        const entry = visible.pastSearches.find((known) => known.searchId === support.searchId);
        if (!search || !entry) throw new Error(`Person ${personId} has no past search ${support.searchId}`);
        const variants = titleVariants(search.function, search.level);
        // No variant of a role holds another of the same role, so the one in the entry is the role.
        const written = variants.find((variant) => entry.text.includes(variant));
        if (!written) throw new Error(`The past-search entry of person ${personId} for search ${search.id} names no title of its role`);
        return [{ what: "past search", where: "past-search entry", written, plain: variants[0], level: searchLevel, jobFunction: search.function }];
      }
      return [];
    });
  const [first] = titles;
  const hides = (title: (typeof titles)[number]) => title.written !== title.plain && (title.level || !title.written.includes(title.jobFunction));
  if (first && titles.every(hides)) {
    return { reason: "title_variant", detail: `The ${first.what} the brief asks about is written "${first.written}" in their ${first.where}, not "${first.plain}".` };
  }

  return {
    reason: "no_clear_reason",
    detail: detail
      ? `${PLAIN} Neither of the funnel's lanes found them.`
      : `${PLAIN} This pipeline saves only its top ${CUTOFF}, so how far down it ranked them is not known.`,
  };
}

// For someone in the top 100: the must-have criteria a full funnel's check failed them on though
// they are true, or null when it made no such mistake.
function checkMistake({ detail, truth }: MissInput, personId: number): Why | null {
  const checked = detail?.checked.find((person) => person.personId === personId);
  const known = truth?.find((person) => person.personId === personId);
  if (!detail || !checked || !known || checked.outcome !== "checked") return null;
  const wrong = detail.criteria.filter((criterion, i) => criterion.mustHave && checked.results[i]?.pass === false && known.truth[i] === true);
  if (wrong.length === 0) return null;
  return {
    reason: "check_wrong",
    detail: `The criteria check failed them on ${wrong.map(describe).join(" and ")}, which they meet, so they ranked at place ${checked.rank}, below everyone who passed.`,
  };
}

const describe = (criterion: Criterion) => `"${criterion.field.replace("_", " ")}: ${criterion.value.join(" or ")}"`;

function noteFactWords(fact: NoteFact, firm: Firm): string {
  switch (fact.kind) {
    case "seat":
      return "the job the brief asks about";
    case "relocation":
      return "where they would move";
    case "availability":
      return "whether they are looking for a job";
    case "pay":
      return "the pay they expect";
    case "next seat":
      return "the job they want next";
    case "company": {
      const name = firm.visible.companies[fact.companyId - 1]?.name ?? `company ${fact.companyId}`;
      return `the ${fact.attribute === "stage" ? "funding stage" : fact.attribute} of ${name}`;
    }
    case "candidacy":
      return "their part in a past search";
  }
}

// The part of the record that holds one supporting place: a work-history row is its line of the
// profile; a note, company record or past-search entry is the whole part.
function piece(support: Support, firm: Firm, record: VisibleRecord): { source: EvidenceSource; text: string } {
  const visible = firm.visible.people[record.personId - 1];
  if (!visible) throw new Error(`Person ${record.personId} is not in the firm`);
  const find = (test: (part: RecordPart) => boolean, what: string) => {
    const part = record.parts.find(test);
    if (!part) throw new Error(`The visible record of person ${record.personId} has no ${what}`);
    return part;
  };
  switch (support.kind) {
    case "row": {
      const row = visible.workHistory[support.seat];
      const company = firm.visible.companies[(row?.companyId ?? 0) - 1];
      if (!row || !company) throw new Error(`Person ${record.personId} has no work-history row ${support.seat + 1}`);
      return profileLine(record, `${row.title}, ${company.name} (`, `), ${row.startYear} to ${row.endYear ?? "present"}`);
    }
    case "note": {
      const planned = firm.notePlans[record.personId - 1]?.find((note) => note.seq === support.seq);
      // Notes are numbered by date in the plan and in the record alike.
      const part = find((part) => part.id === `note ${support.seq}`, `note ${support.seq}`);
      if (part.evidence.kind !== "note" || part.evidence.date !== planned?.writtenOn) {
        throw new Error(`Note ${support.seq} of person ${record.personId} is not the planned note of ${planned?.writtenOn ?? "no date"}`);
      }
      return { source: part.evidence, text: part.text };
    }
    case "company": {
      const company = firm.visible.companies[support.companyId - 1];
      if (!company) throw new Error(`Company ${support.companyId} is not in the firm`);
      // A company the person also has a row at is told in the profile, not in a record of its own.
      const row = visible.workHistory.find((entry) => entry.companyId === support.companyId);
      if (row) return profileLine(record, `${row.title}, ${company.name} (`, `), ${row.startYear} to ${row.endYear ?? "present"}`);
      const part = find((part) => part.evidence.kind === "company" && part.evidence.name === company.name, `record of ${company.name}`);
      return { source: part.evidence, text: part.text };
    }
    case "past_search": {
      const entry = visible.pastSearches.find((search) => search.searchId === support.searchId);
      const part = find((part) => part.evidence.kind === "past_search" && part.text === entry?.text, `past-search entry for search ${support.searchId}`);
      return { source: part.evidence, text: part.text };
    }
  }
}

function profileLine(record: VisibleRecord, start: string, end: string): { source: EvidenceSource; text: string } {
  const profile = record.parts.find((part) => part.id === "profile");
  const line = profile?.text.split("\n").find((text) => text.startsWith(start) && text.endsWith(end));
  if (!line) throw new Error(`The profile of person ${record.personId} has no line "${start}…${end}"`);
  return { source: { kind: "profile" }, text: line };
}

// The profile's first line is the headline.
function headline(record: VisibleRecord): string {
  const profile = record.parts.find((part) => part.id === "profile");
  if (!profile) throw new Error(`Person ${record.personId} has no profile`);
  return profile.text.split("\n", 1)[0] ?? "";
}

function dedupe<T>(pieces: T[]): T[] {
  return pieces.filter((piece, i) => pieces.findIndex((other) => JSON.stringify(other) === JSON.stringify(piece)) === i);
}
