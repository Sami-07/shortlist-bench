import type { Kysely } from "kysely";
import type { PipelineDatabase } from "./db";
import type { EvidenceSource } from "./search-detail";

// A person's visible record as the criteria check reads it, in parts the model cites by id
// ("profile", "note 2", "past search 1", "company 1"). Each part's text is exactly what the
// database stores, so a quote can be checked against it.
export type RecordPart = { id: string; evidence: EvidenceSource; heading: string; text: string };
export type VisibleRecord = { personId: number; name: string; headline: string; parts: RecordPart[] };

// Reads the visible records of these people through the pipeline's login. Besides the profile,
// notes and past-search lines, a record holds the CRM's record of every company its notes or
// past-search lines name that its work history does not: a note can give a new job whose
// industry or owner only the company's record says.
export async function readRecords(db: Kysely<PipelineDatabase>, personIds: number[]): Promise<Map<number, VisibleRecord>> {
  const records = new Map<number, VisibleRecord>();
  if (personIds.length === 0) return records;
  const [chunks, companies, seats] = await Promise.all([
    db
      .selectFrom("visible.chunk")
      .innerJoin("visible.person", "visible.person.id", "visible.chunk.person_id")
      .select(["visible.chunk.person_id", "visible.chunk.kind", "visible.chunk.body", "visible.person.name", "visible.person.headline"])
      .where("visible.chunk.person_id", "in", personIds)
      .orderBy("visible.chunk.person_id")
      .orderBy("visible.chunk.id")
      .execute(),
    db.selectFrom("visible.company").selectAll().orderBy("name").execute(),
    db.selectFrom("visible.work_history").select(["person_id", "company_id"]).where("person_id", "in", personIds).execute(),
  ]);
  // Notes write company names exactly as the CRM does. Matching them here, in one pattern, is far
  // quicker than comparing every chunk with every company in the database. A name counts only as
  // whole words, and the longest name is tried first, so a short name is never found inside a
  // longer word or inside another company's name.
  const names = companies.map((company) => company.name).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}])`, "gu");

  for (const personId of personIds) {
    const own = chunks.filter((chunk) => chunk.person_id === personId);
    const first = own[0];
    if (first === undefined) throw new Error(`Person ${personId} has no visible record`);
    const parts: RecordPart[] = [];
    const profile = own.find((chunk) => chunk.kind === "profile");
    if (profile) parts.push({ id: "profile", evidence: { kind: "profile" }, heading: "the CRM's profile", text: withoutContextLine(profile.body) });

    // A chunk's first line is its context line: person, current title, kind and date.
    const notes = own
      .filter((chunk) => chunk.kind === "note")
      .map((chunk) => {
        const [kind, date] = contextLine(chunk.body).slice(-2);
        if (date === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`A note of person ${personId} has no date in its context line`);
        return { kind, date, text: withoutContextLine(chunk.body) };
      })
      .sort((a, b) => a.date.localeCompare(b.date));
    notes.forEach((note, i) => {
      const id = `note ${i + 1}`;
      const heading = `${note.kind === "call summary" ? "a call summary" : "a recruiter's note"} written on ${note.date}`;
      parts.push({ id, evidence: { kind: "note", date: note.date }, heading, text: note.text });
    });

    own
      .filter((chunk) => chunk.kind === "past_search")
      .forEach((chunk, i) => {
        const year = Number(contextLine(chunk.body).at(-1));
        if (!Number.isInteger(year)) throw new Error(`A past-search line of person ${personId} has no year in its context line`);
        parts.push({ id: `past search ${i + 1}`, evidence: { kind: "past_search", year }, heading: `the firm's past-search entry from ${year}`, text: withoutContextLine(chunk.body) });
      });

    const named = new Set(own.filter((chunk) => chunk.kind !== "profile").flatMap((chunk) => [...chunk.body.matchAll(pattern)].map((match) => match[0])));
    const worked = new Set(seats.filter((seat) => seat.person_id === personId).map((seat) => seat.company_id));
    companies
      .filter((company) => named.has(company.name) && !worked.has(company.id))
      .forEach((company, i) => {
        // Written as the profile writes a company's details, leaving out what the CRM lacks.
        const details = [
          company.industry,
          company.stage,
          company.ownership,
          company.revenue && `${company.revenue} revenue`,
          `${company.headcount} people`,
          `HQ ${company.hq}`,
        ].filter(Boolean);
        const text = `${company.name} (${details.join(", ")})`;
        parts.push({ id: `company ${i + 1}`, evidence: { kind: "company", name: company.name }, heading: "the CRM's record of a company named above", text });
      });
    records.set(personId, { personId, name: first.name, headline: first.headline, parts });
  }
  return records;
}

// The record as the model reads it: each part under its id and heading.
export function renderRecord(record: VisibleRecord): string {
  return [`Person: ${record.name}`, ...record.parts.map((part) => `[${part.id}] ${part.heading}\n${part.text}`)].join("\n\n");
}

const contextLine = (body: string) => (body.split("\n", 1)[0] ?? "").split(" · ");
const withoutContextLine = (body: string) => body.slice(body.indexOf("\n") + 1);
