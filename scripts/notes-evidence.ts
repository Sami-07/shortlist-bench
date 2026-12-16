import nextEnv from "@next/env";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { answerKey, BRIEFS } from "../src/lib/briefs";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { z } from "zod";
import { notesInput } from "../src/lib/notes";
import { answered, noteChunks, readRecord, readReply } from "../src/lib/notes-job";
import { compareReading, EMPTY_READING, NoteReading } from "../src/lib/notes-reading";
import { unsupportedFacts } from "../src/lib/notes-evidence";

nextEnv.loadEnvConfig(process.cwd(), true);

// Checks, at no cost, that every fact a brief tests, dev and test, is supported by the finished
// visible record of everyone in its answer key: the CRM's own fields, or a note the notes job
// accepted for the person's current facts, stored as accepted, whose saved blind reading holds
// each planned fact. The checks that accepted a note changed during the sample runs under the same
// prompt, so the saved reading is compared with the plan again, for lost facts only.
const Completion = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1) });
// Readings made before the reading gained its newer fields lack them. Those fields only ever add
// findings, so a lost fact reads the same with them left empty. Before places were read in the
// note's own words, the reader named each city in relocation_cities.
function savedReading(body: string, seqs: number[]): Map<number, NoteReading> | null {
  try {
    const content = Completion.parse(JSON.parse(body)).choices[0]?.message.content ?? "";
    const notes = z.record(z.string(), z.record(z.string(), z.unknown())).parse(JSON.parse(content));
    return new Map(
      seqs.map((seq) => {
        const { relocation_cities: cities, ...note } = notes[`note_${seq}`] ?? {};
        return [seq, NoteReading.parse({ ...EMPTY_READING, relocation_places: cities ?? [], ...note })];
      }),
    );
  } catch {
    return null;
  }
}
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
if (!databaseUrl.ok) {
  console.error(databaseUrl.problem);
  process.exit(1);
}
const db = connectDatabase(databaseUrl.value);
try {
  const stored = await db.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirst();
  if (!stored) throw new Error("The database holds no firm; run pnpm generate first");
  const firm = generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS });
  const rawDir = join(process.cwd(), ".notes", `seed-${stored.seed}`);
  const keys = BRIEFS.map((brief) => ({ brief, people: answerKey(brief.rule, firm) }));
  const personIds = [...new Set(keys.flatMap((key) => key.people))].sort((a, b) => a - b);
  const chunks = await db.selectFrom("visible.chunk").select(["person_id", "note_seq", "body"]).where("kind", "=", "note").where("person_id", "in", personIds).execute();

  // For each person, the notes their finished record carries with evidence, and why any is missing.
  const records = new Map<number, { holds: Set<number>; why: string[] }>();
  for (const personId of personIds) {
    const input = notesInput(firm, personId);
    const inputHash = createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 16);
    const record = await readRecord(rawDir, personId);
    const good = record?.attempts.findLast((attempt) => attempt.problems?.length === 0);
    if (!good || good.inputHash !== inputHash) {
      records.set(personId, { holds: new Set(), why: [good ? "the accepted notes were written from other facts" : "no accepted notes"] });
      continue;
    }
    const written = readReply(good, input);
    const seqs = input.notes.map((note) => note.seq);
    const reading = good.readings?.filter(answered).map((call) => savedReading(call.reply?.body ?? "", seqs)).find((read) => read !== null);
    if (!written.ok || !reading) {
      records.set(personId, { holds: new Set(), why: [written.ok ? "the accepted notes were never read back" : "the accepted reply no longer reads as notes"] });
      continue;
    }
    const holds = new Set<number>();
    const why: string[] = [];
    for (const row of noteChunks(firm, personId, written.notes)) {
      const note = input.notes.find((entry) => entry.seq === row.note_seq);
      if (!note) continue;
      if (chunks.find((chunk) => chunk.person_id === personId && chunk.note_seq === row.note_seq)?.body !== row.body) {
        why.push(`note ${row.note_seq} is not stored as accepted`);
        continue;
      }
      const lost = compareReading(reading.get(note.seq) ?? EMPTY_READING, note, input.name).filter((finding) => finding.problem === "lost");
      if (lost.length > 0) {
        why.push(`note ${row.note_seq} reads back without its ${lost.map((finding) => finding.detail).join(", ")}`);
        continue;
      }
      holds.add(row.note_seq);
    }
    records.set(personId, { holds, why });
  }

  let missing = 0;
  for (const { brief, people } of keys) {
    for (const personId of people) {
      const record = records.get(personId);
      for (const fact of unsupportedFacts(brief.rule, firm, personId, (seq) => record?.holds.has(seq) ?? false)) {
        missing++;
        console.log(`${brief.id} (${brief.set}) person ${personId}: no evidence for ${fact}; ${record?.why.join("; ") || "no note plans it"}`);
      }
    }
  }
  const tested = keys.reduce((sum, key) => sum + key.people.length, 0);
  console.log(
    `${keys.length} briefs, ${personIds.length} people in their answer keys, ${tested} brief and person pairs: ` +
      `${missing === 0 ? "every tested fact has evidence" : `${missing} tested facts without evidence`}.`,
  );
  process.exitCode = missing === 0 ? 0 : 1;
} finally {
  await db.destroy();
}
