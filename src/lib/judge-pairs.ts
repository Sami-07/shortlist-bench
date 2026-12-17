import type { Kysely } from "kysely";
import { BRIEFS } from "./briefs";
import { criteriaTruth, seatMeets, truthFacts } from "./criteria-truth";
import type { Database } from "./db";
import { generateFirm, type Firm } from "./firm";
import type { Criterion } from "./funnel-criteria";
import { JUDGE_SEARCHES, type JudgeSearch } from "./judge-searches";
import { factCode } from "./note-plan";
import { randomFor, shuffle } from "./random";

// The judge check: how often a model is right when it judges a person against a criterion whose
// truth the hidden facts give. A pair is one person and one criterion of a search; one call judges
// a person against every criterion of a search, so it makes several pairs.

const COMPANY_DETAIL = { funding_stage: "stage", ownership: "ownership", revenue: "revenue" } as const;
// Whether a field is a company detail a CRM record can leave out (funding stage, ownership, revenue).
const isCompanyDetail = (field: Criterion["field"]): field is keyof typeof COMPANY_DETAIL => field in COMPANY_DETAIL;
const NOTE_FACT = { relocation: "relocation", availability: "availability", pay: "pay", next_role: "next_seat" } as const;

// Whether the person's visible record can show the criterion's truth, so a judge that reads it
// well gets it right. The record leaves facts out, and a stale profile row can state a wrong one:
// - A job criterion needs every job the person held in the profile or in a stored note. A job
//   missing from both leaves the profile's row for the job before it reading as current.
// - A true funding stage, ownership or revenue needs that detail, from the CRM's record or a stored
//   note, for every job at a company that has it. Left out, the record says nothing, which reads
//   as a fail, so a false one is always shown.
// - A true relocation, availability, pay or job wanted next needs a stored note planned to carry it.
// - A past search always has its own line in the record.
// storedNotes holds the numbers (seq) of the person's planned notes that are stored as chunks.
export function recordShows(criterion: Criterion, isTrue: boolean, personId: number, firm: Firm, storedNotes: ReadonlySet<number>): boolean {
  const person = firm.people[personId - 1];
  const visible = firm.visible.people[personId - 1];
  const plan = firm.notePlans[personId - 1];
  if (!person || !visible || !plan) throw new Error(`Person ${personId} is not in the firm`);
  const noted = (code: string) => plan.some((note) => storedNotes.has(note.seq) && note.facts.some((fact) => factCode(fact) === code));
  const field = criterion.field;

  if (field === "past_search") return true;
  if (field === "other") return false;
  if (field === "relocation" || field === "availability" || field === "pay" || field === "next_role") return !isTrue || noted(NOTE_FACT[field]);

  const everyJobShown = person.seats.every((_, i) => i < visible.workHistory.length || noted(`seat:${i + 1}`));
  if (!everyJobShown) return false;
  if (!isTrue || !isCompanyDetail(field)) return true;
  const attribute = COMPANY_DETAIL[field];
  return person.seats.every((seat) => {
    const company = firm.companies[seat.companyId - 1];
    const record = firm.visible.companies[seat.companyId - 1];
    if (!company || !record) throw new Error(`Company ${seat.companyId} is not in the firm`);
    const value = company[attribute];
    const hasIt = value !== null && criterion.value.includes(value);
    return !hasIt || record[attribute] !== null || noted(`company:${seat.companyId}:${attribute}`);
  });
}

export type EvidencePlace = "notes" | "profile" | "past_search";

// Where the record holds what a criterion is about, to tell whether a judge reads notes as well as
// the CRM's own fields. Relocation, availability, pay and the job wanted next are only in notes,
// and past searches have their own lines. A job criterion sits in the notes when a job that meets
// it is given only by a note (a stale profile), or, for a funding stage, ownership or revenue, when
// a note gives that detail of a company of a job that meets it; otherwise in the profile.
export function evidencePlace(criterion: Criterion, personId: number, firm: Firm): EvidencePlace {
  const field = criterion.field;
  if (field === "past_search") return "past_search";
  if (criterion.kind === "semantic") return "notes";
  const person = firm.people[personId - 1];
  const visible = firm.visible.people[personId - 1];
  const plan = firm.notePlans[personId - 1];
  if (!person || !visible || !plan) throw new Error(`Person ${personId} is not in the firm`);
  const companies = new Map(firm.companies.map((company) => [company.id, company]));
  const planned = (code: string) => plan.some((note) => note.facts.some((fact) => factCode(fact) === code));
  const inNotes = person.seats.some((seat, i) => {
    if (!seatMeets(criterion, seat, companies)) return false;
    if (i >= visible.workHistory.length) return true;
    return isCompanyDetail(field) && planned(`company:${seat.companyId}:${COMPANY_DETAIL[field]}`);
  });
  return inNotes ? "notes" : "profile";
}

// One call of the check: a person judged against every criterion of a search, with each
// criterion's truth by hidden facts and where its evidence sits.
export type JudgeCase = { searchId: string; personId: number; truth: boolean[]; evidence: EvidencePlace[] };

// Draws people for each search so that each criterion is true for as many of them as it is false.
// For every criterion it takes perKind people who fail only that criterion (near-misses) and
// perKind people who meet only that criterion: a near-miss on one criterion makes the others true,
// and someone meeting only one makes the others false, so the two kinds balance each other. A
// person whose truth on some criterion cannot be told, or whose record cannot show it
// (recordShows), is never drawn. The draw is fixed by the firm's seed; a kind with fewer people
// than perKind gives all it has.
export function drawJudgeCases(searches: JudgeSearch[], firm: Firm, storedNotes: ReadonlyMap<number, ReadonlySet<number>>, perKind: number): JudgeCase[] {
  const facts = truthFacts(firm);
  const cases: JudgeCase[] = [];
  for (const search of searches) {
    const indexes = search.criteria.map((_, i) => i);
    // A kind is the set of criteria a person fails, written as their numbers, such as "0,2".
    const kinds = [...new Set(indexes.flatMap((i) => [String(i), indexes.filter((j) => j !== i).join(",")]))];
    const byKind = new Map<string, { personId: number; truth: boolean[] }[]>(kinds.map((kind) => [kind, []]));
    for (const person of firm.people) {
      const truth = criteriaTruth(search.criteria, person, search.rule, facts);
      if (!truth.every((isTrue): isTrue is boolean => isTrue !== null)) continue;
      const notes = storedNotes.get(person.id) ?? new Set<number>();
      const shown = search.criteria.every((criterion, i) => {
        const isTrue = truth[i];
        if (isTrue === undefined) throw new Error(`${search.id} has no truth for criterion ${i + 1}`);
        return recordShows(criterion, isTrue, person.id, firm, notes);
      });
      if (!shown) continue;
      byKind.get(indexes.filter((i) => !truth[i]).join(","))?.push({ personId: person.id, truth });
    }
    for (const [kind, people] of byKind) {
      shuffle(randomFor(firm.seed, "judge", search.id, kind), people);
      for (const { personId, truth } of people.slice(0, perKind)) {
        const evidence = search.criteria.map((criterion) => evidencePlace(criterion, personId, firm));
        cases.push({ searchId: search.id, personId, truth, evidence });
      }
    }
  }
  return cases;
}

// People drawn for each kind of near-miss in each search (see drawJudgeCases).
const PER_KIND = 2;

// The judge check's calls, the same for every judge: the stored firm made again from its seed, and
// the people drawn from it, given which of their planned notes are stored.
export async function readJudgeCases(owner: Kysely<Database>): Promise<{ firm: Firm; cases: JudgeCase[] }> {
  const stored = await owner.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirstOrThrow();
  const firm = generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS });
  const noteRows = await owner.selectFrom("visible.chunk").select(["person_id", "note_seq"]).where("kind", "=", "note").execute();
  const storedNotes = new Map<number, Set<number>>();
  for (const row of noteRows) {
    if (row.note_seq === null) continue;
    storedNotes.set(row.person_id, (storedNotes.get(row.person_id) ?? new Set<number>()).add(row.note_seq));
  }
  return { firm, cases: drawJudgeCases(JUDGE_SEARCHES, firm, storedNotes, PER_KIND) };
}
