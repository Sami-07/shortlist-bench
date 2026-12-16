import { z } from "zod";
import { candidacyMatches, indexFacts, seatMatches, type Rule } from "./briefs";
import type { Firm } from "./firm";
import { factCode, type NoteFact } from "./note-plan";
import { replyObject } from "./notes-hive";
import { EMPTY_READING, NoteReading } from "./notes-reading";

// A saved blind reading of each note, or what is wrong with it. Readings made before the reading
// gained its newer fields lack them, which only ever add findings, so they are left empty; before
// places were read in the note's own words, the reader named each city in relocation_cities.
export function readSavedReading(
  call: Parameters<typeof replyObject>[0],
  seqs: number[],
): { ok: true; readings: Map<number, NoteReading> } | { ok: false; problems: string[] } {
  const object = replyObject(call);
  if (!object.ok) return object;
  const notes = z.record(z.string(), z.unknown()).safeParse(object.value);
  if (!notes.success) return { ok: false, problems: ["the reading is not a json object"] };
  const readings = new Map<number, NoteReading>();
  for (const seq of seqs) {
    const saved = z.record(z.string(), z.unknown()).safeParse(notes.data[`note_${seq}`]);
    if (!saved.success) {
      return { ok: false, problems: [`the reading of note ${seq} is not a reading: ${saved.error.issues[0]?.message ?? ""}`] };
    }
    const { relocation_cities: cities, ...note } = saved.data;
    const reading = NoteReading.safeParse({ ...EMPTY_READING, relocation_places: cities ?? [], ...note });
    if (!reading.success) {
      return { ok: false, problems: [`the reading of note ${seq} is not a reading: ${reading.error.issues[0]?.message ?? ""}`] };
    }
    readings.set(seq, reading.data);
  }
  return { ok: true, readings };
}

// A place in a person's finished visible record that states a tested fact: a work-history row (by
// the index of its seat, which is the row's index too), a planned note and the fact it carries, the
// CRM's record of a company, or a past-search entry.
export type Support =
  | { kind: "row"; seat: number }
  | { kind: "note"; seq: number; fact: NoteFact }
  | { kind: "company"; companyId: number }
  | { kind: "past_search"; searchId: number };

// One fact a brief's rule tests, and each way the person's finished record supports it. A way is
// every place needed together, such as a job's row and the note that gives its company's missing
// funding stage. A fact with no ways is not supported.
export type TestedFact = { fact: string; ways: Support[][] };

// The facts a brief's rule tests for one person in its answer key, each with the ways their finished
// record supports it: the CRM's own fields, or a planned note that `holds` says the finished record
// carries. A seat condition is supported by a matching seat whose row or note, and whose company
// details, are all supported.
export function testedFacts(rule: Rule, firm: Firm, personId: number, holds: (seq: number, fact: NoteFact) => boolean): TestedFact[] {
  const person = firm.people[personId - 1];
  const visible = firm.visible.people[personId - 1];
  if (!person || !visible) throw new Error(`Person ${personId} is not in the firm`);
  const index = indexFacts(firm);
  const notesOf = (fact: NoteFact): Support[] =>
    (firm.notePlans[personId - 1] ?? [])
      .filter((note) => note.facts.some((planned) => factCode(planned) === factCode(fact)) && holds(note.seq, fact))
      .map((note) => ({ kind: "note", seq: note.seq, fact }));
  const inNotes = (fact: NoteFact) => notesOf(fact).map((note) => [note]);
  const facts: TestedFact[] = [];

  if (rule.seat) {
    const condition = rule.seat;
    const ways = person.seats.flatMap((seat, i) => {
      if (!seatMatches(condition, seat, index)) return [];
      // A stale profile lacks the newest seat, which only a note tells; every other seat has its row.
      const job = i < visible.workHistory.length ? { kind: "row" as const, seat: i } : notesOf({ kind: "seat", seat: i + 1 })[0];
      if (!job) return [];
      const way: Support[] = [job];
      // A job only a note tells is at a company whose details are in the CRM's record of it.
      if (job.kind === "note" && condition.company) way.push({ kind: "company", companyId: seat.companyId });
      const company = firm.visible.companies[seat.companyId - 1];
      for (const attribute of Object.keys(condition.company ?? {})) {
        if (attribute !== "stage" && attribute !== "ownership" && attribute !== "revenue") continue;
        if ((company?.[attribute] ?? null) !== null) continue;
        const note = notesOf({ kind: "company", companyId: seat.companyId, attribute })[0];
        if (!note) return [];
        way.push(note);
      }
      return [way];
    });
    facts.push({ fact: `seat ${JSON.stringify(condition)}`, ways });
  }
  if (rule.relocatesTo) facts.push({ fact: `relocates to ${rule.relocatesTo}`, ways: inNotes({ kind: "relocation" }) });
  if (rule.availability) facts.push({ fact: `job search ${rule.availability}`, ways: inNotes({ kind: "availability" }) });
  if (rule.payUnderK !== undefined) facts.push({ fact: `pay under ${rule.payUnderK}k`, ways: inNotes({ kind: "pay" }) });
  if (rule.wantsNext) facts.push({ fact: `wants ${rule.wantsNext.level} ${rule.wantsNext.function} next`, ways: inNotes({ kind: "next seat" }) });
  if (rule.candidacy) {
    const condition = rule.candidacy;
    const supported = person.candidacies
      .filter((candidacy) => candidacyMatches(condition, candidacy, index))
      .flatMap((candidacy): Support[] => {
        if (visible.pastSearches.some((entry) => entry.searchId === candidacy.searchId)) {
          return [{ kind: "past_search", searchId: candidacy.searchId }];
        }
        return notesOf({ kind: "candidacy", searchId: candidacy.searchId }).slice(0, 1);
      });
    const needed = condition.searches ?? 1;
    facts.push({ fact: `past search ${JSON.stringify(condition)}`, ways: supported.length >= needed ? [supported.slice(0, needed)] : [] });
  }
  return facts;
}

// The facts a brief's rule tests for one person in its answer key that their finished visible
// record does not support (see testedFacts).
export function unsupportedFacts(rule: Rule, firm: Firm, personId: number, holds: (seq: number, fact: NoteFact) => boolean): string[] {
  return testedFacts(rule, firm, personId, holds)
    .filter((fact) => fact.ways.length === 0)
    .map((fact) => fact.fact);
}
