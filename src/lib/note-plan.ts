import { FIRM_YEAR, type CompanyFacts, type PersonFacts, type SearchFacts } from "./facts";
import { RECRUITERS } from "./firm-lists";
import type { VisibleCompany, VisiblePerson } from "./firm-visible";
import { randomFor, shuffle, type Random } from "./random";

export type CompanyDetail = "stage" | "ownership" | "revenue";

// A hidden fact a note will carry. Seats are numbered from 1 in the person's hidden seats.
export type NoteFact =
  | { kind: "seat"; seat: number }
  | { kind: "relocation" }
  | { kind: "availability" }
  | { kind: "pay" }
  | { kind: "next seat" }
  | { kind: "company"; companyId: number; attribute: CompanyDetail }
  | { kind: "candidacy"; searchId: number };

// The plan for one note: when a recruiter wrote it, whether it is a note or a call summary, which
// recruiter (an index into RECRUITERS) and which hidden facts it carries. No text is written here.
export type PlannedNote = { seq: number; writtenOn: string; kind: "note" | "call"; recruiter: number; facts: NoteFact[] };

// The company details a brief can test and the CRM may lack. Briefs test all of them on a current
// seat, but only stage and ownership on a past one, so a past employer's revenue is never noted.
const CURRENT_EMPLOYER_DETAILS: CompanyDetail[] = ["stage", "ownership", "revenue"];
const PAST_EMPLOYER_DETAILS: CompanyDetail[] = ["stage", "ownership"];
const MIN_NOTES = 2;
const MAX_NOTES = 4;
// Facts about now are spread over enough recent notes for about this many each.
const RECENT_FACTS_PER_NOTE = 3;
// Notes are dated up to the end of November in the firm's year.
const LAST_NOTE_MONTH = 11;

type Draft = { year: number; facts: NoteFact[] };

// Decides, for each of a person's 2 to 4 notes, its date and the hidden facts it carries:
// - Facts about now go in recent notes, dated in the last two years and not before the current
//   seat began: availability, expected pay, the seat wanted next, relocation if any, and the
//   current employer's missing details. When the profile is stale, one of them tells of the move
//   to the newest seat, together with the new employer's missing details.
// - A past employer's missing details go in a note about the seat there, dated while it was held.
// - Any remaining notes each carry one fact from their own year: a past search the person was
//   part of, or a seat they held then.
export function planNotes(
  seed: number,
  person: PersonFacts,
  visible: VisiblePerson,
  companies: CompanyFacts[],
  visibleCompanies: VisibleCompany[],
  searches: Map<number, SearchFacts>,
): PlannedNote[] {
  const random = randomFor(seed, "person", person.id, "notes");
  const current = person.seats.at(-1);
  if (!current) throw new Error(`Person ${person.id} has no seats`);
  const missing = (companyId: number, details: CompanyDetail[]): NoteFact[] => {
    const truth = companies[companyId - 1];
    const shown = visibleCompanies[companyId - 1];
    if (!truth || !shown) throw new Error(`Person ${person.id} worked at unknown company ${companyId}`);
    return details
      .filter((detail) => shown[detail] === null && truth[detail] !== null)
      .map((attribute) => ({ kind: "company", companyId, attribute }));
  };

  const stale = visible.workHistory.length < person.seats.length;
  const employer = missing(current.companyId, CURRENT_EMPLOYER_DETAILS);
  const move: NoteFact[] = stale ? [{ kind: "seat", seat: person.seats.length }, ...employer] : [];
  const status: NoteFact[] = [{ kind: "availability" }, { kind: "pay" }, { kind: "next seat" }];
  if (person.relocatesTo.length > 0) status.push({ kind: "relocation" });
  if (!stale) status.push(...employer);
  shuffle(random, status);

  const told = new Set([current.companyId]);
  const pastEmployers: Draft[] = [];
  const otherSeats: Draft[] = [];
  person.seats.slice(0, -1).forEach((seat, i) => {
    const year = random.int(seat.startYear, (seat.endYear ?? FIRM_YEAR) - 1);
    const details = told.has(seat.companyId) ? [] : missing(seat.companyId, PAST_EMPLOYER_DETAILS);
    told.add(seat.companyId);
    (details.length > 0 ? pastEmployers : otherSeats).push({ year, facts: [{ kind: "seat", seat: i + 1 }, ...details] });
  });

  const recentFacts = move.length + status.length;
  const minRecent = Math.ceil(recentFacts / RECENT_FACTS_PER_NOTE);
  // With too many past employers to note one by one, the oldest are told in the note about the
  // next one, which is dated later than all of them.
  while (minRecent + pastEmployers.length > MAX_NOTES) {
    const [oldest, next] = pastEmployers;
    if (!oldest || !next) throw new Error(`Person ${person.id} has too many facts about now for ${MAX_NOTES} notes`);
    pastEmployers.splice(0, 2, { year: next.year, facts: [...oldest.facts, ...next.facts] });
  }

  const others: Draft[] = [
    ...person.candidacies.map((candidacy): Draft => {
      const search = searches.get(candidacy.searchId);
      if (!search) throw new Error(`Person ${person.id} has a candidacy in unknown search ${candidacy.searchId}`);
      return { year: search.year, facts: [{ kind: "candidacy", searchId: candidacy.searchId }] };
    }),
    ...otherSeats,
  ];
  shuffle(random, others);

  const wanted = random.int(MIN_NOTES, MAX_NOTES);
  const fillers = others.slice(0, Math.max(0, wanted - minRecent - pastEmployers.length));
  const recentCount = Math.min(recentFacts, Math.max(minRecent, wanted - pastEmployers.length - fillers.length));
  const firstRecentYear = Math.max(FIRM_YEAR - 1, current.startYear);
  const recent: Draft[] = Array.from({ length: recentCount }, (_, i) => ({
    year: random.int(firstRecentYear, FIRM_YEAR),
    facts: i === 0 ? [...move] : [],
  }));
  const firstStatusNote = move.length > 0 && recentCount > 1 ? 1 : 0;
  status.forEach((fact, j) => recent[firstStatusNote + (j % (recentCount - firstStatusNote))].facts.push(fact));

  return [...recent, ...pastEmployers, ...fillers]
    .map(({ year, facts }) => ({
      writtenOn: noteDate(random, year),
      kind: random.pick(["note", "call"] as const),
      recruiter: random.int(0, RECRUITERS.length - 1),
      facts,
    }))
    .sort((a, b) => a.writtenOn.localeCompare(b.writtenOn))
    .map((note, i) => ({ seq: i + 1, ...note }));
}

function noteDate(random: Random, year: number): string {
  const month = random.int(1, year === FIRM_YEAR ? LAST_NOTE_MONTH : 12);
  const day = random.int(1, 28);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// How a note fact is stored: "availability", "pay", "next_seat", "relocation", "seat:<n>",
// "company:<company id>:<stage|ownership|revenue>" or "candidacy:<search id>".
export function factCode(fact: NoteFact): string {
  switch (fact.kind) {
    case "seat":
      return `seat:${fact.seat}`;
    case "company":
      return `company:${fact.companyId}:${fact.attribute}`;
    case "candidacy":
      return `candidacy:${fact.searchId}`;
    case "next seat":
      return "next_seat";
    default:
      return fact.kind;
  }
}
