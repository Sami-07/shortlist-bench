import { z } from "zod";
import type { Firm } from "./firm";
import { seatOn, type NotesInput } from "./notes";
import { answered, replyObject, type Hive, type HiveCall } from "./notes-hive";
import { compareReading, EMPTY_READING, NoteReading, readingPrompt, type ReadAlongside } from "./notes-reading";
import type { Attempt } from "./notes-record";
import { scanNote } from "./notes-scan";

export const MIN_WORDS = 40;
const MAX_WORDS = 150;
// Four readings in json stay well under this.
export const MAX_READING_TOKENS = 4000;
// The reading is a check, so it should give the same answer every time; the writing keeps the
// model's default temperature for varied notes.
export const READING_TEMPERATURE = 0;
// Readings that got an answer, per write, when a reading's reply cannot be used.
const MAX_READINGS = 2;

export type WrittenNote = { seq: number; text: string };

// What is wrong with a write's notes, as one line per problem; none means they are accepted.
// Checks run cheapest first: the reply's shape and length, then the word scan, and only when
// both pass, a blind reading, which costs a call unless a usable one is already saved.
export async function checkWrite(
  attempt: Attempt,
  input: NotesInput,
  firm: Firm,
  hive: Hive,
  save: () => Promise<void>,
): Promise<string[]> {
  const written = readReply(attempt, input);
  if (!written.ok) return written.problems;
  const scanned = scanNotes(firm, input, written.notes);
  if (scanned.length > 0) return scanned;

  const readings = (attempt.readings ??= []);
  const toRead = input.notes.map((note) => ({ ...note, text: written.notes.find((entry) => entry.seq === note.seq)?.text ?? "" }));
  for (;;) {
    const reads = readings.filter(answered).map((reading) => readReading(reading, input));
    const usable = reads.find((read) => read.ok);
    if (usable) {
      return toRead.flatMap((note) => {
        const reading = usable.readings.get(note.seq) ?? EMPTY_READING;
        return compareReading(reading, note, input.name, alongside(firm, input.personId, note)).map((finding) => inNote(note.seq, finding));
      });
    }
    if (reads.length >= MAX_READINGS) {
      return ["the blind check gave no usable reading", ...reads.flatMap((read) => (read.ok ? [] : read.problems))];
    }
    const prompt = readingPrompt(input.name, toRead);
    await hive.call(readings, (startedAt) => ({ startedAt }), save, prompt, MAX_READING_TOKENS, READING_TEMPERATURE);
  }
}

// The word scan of every note of a write, as problem lines.
export function scanNotes(firm: Firm, input: NotesInput, written: WrittenNote[]): string[] {
  const companies = firm.visible.companies.map((company) => company.name);
  return input.notes.flatMap((note) => {
    const text = written.find((entry) => entry.seq === note.seq)?.text ?? "";
    return scanNote(text, note, input, companies).map((finding) => inNote(note.seq, finding));
  });
}

const inNote = (seq: number, finding: { problem: string; kind: string; detail: string }) =>
  `note ${seq}: ${finding.problem} ${finding.kind}: ${finding.detail}`;

// The reader sees all of a person's notes at once, so the comparison is told the job the person
// held on each note's date, which the reader may have filled in from another note.
function alongside(firm: Firm, personId: number, note: WrittenNote & { writtenOn: string }): ReadAlongside {
  const person = firm.people[personId - 1];
  const seat = person && seatOn(person.seats, note.writtenOn);
  const company = seat && firm.visible.companies[seat.companyId - 1]?.name;
  const heldThen = seat && company ? { company, function: seat.function, level: seat.level, startYear: seat.startYear } : null;
  return { text: note.text, heldThen };
}

const NotesReply = z.record(z.string(), z.string());
const ReadingsReply = z.record(z.string(), z.unknown());

// Reads the notes out of a saved reply, or says what is wrong with it.
export function readReply(attempt: Attempt, input: NotesInput): { ok: true; notes: WrittenNote[] } | { ok: false; problems: string[] } {
  const object = replyObject(attempt);
  if (!object.ok) return object;
  const reply = NotesReply.safeParse(object.value);
  if (!reply.success) return { ok: false, problems: ["the reply is not notes json"] };
  const wanted = input.notes.map((note) => `note_${note.seq}`);
  // An extra key is ignored: each note is read from its own key.
  const got = Object.keys(reply.data);
  if (!wanted.every((key) => got.includes(key))) {
    return { ok: false, problems: [`expected ${wanted.join(", ")}, got ${got.join(", ") || "none"}`] };
  }
  const notes = input.notes.map((note) => ({ seq: note.seq, text: (reply.data[`note_${note.seq}`] ?? "").trim() }));
  const problems = notes.flatMap((note) => {
    const count = note.text.split(/\s+/).filter(Boolean).length;
    return count < MIN_WORDS || count > MAX_WORDS ? [`note ${note.seq} has ${count} words`] : [];
  });
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, notes };
}

// Reads the blind check's reading of each note out of a saved reply.
export function readReading(
  call: HiveCall,
  input: { notes: { seq: number }[] },
): { ok: true; readings: Map<number, NoteReading> } | { ok: false; problems: string[] } {
  const object = replyObject(call);
  if (!object.ok) return object;
  const reply = ReadingsReply.safeParse(object.value);
  if (!reply.success) return { ok: false, problems: ["the reading is not a json object"] };
  const readings = new Map<number, NoteReading>();
  for (const note of input.notes) {
    const reading = NoteReading.safeParse(reply.data[`note_${note.seq}`]);
    if (!reading.success) {
      return { ok: false, problems: [`the reading of note ${note.seq} is not a reading: ${reading.error.issues[0]?.message ?? ""}`] };
    }
    readings.set(note.seq, reading.data);
  }
  return { ok: true, readings };
}
