import nextEnv from "@next/env";
import { join } from "node:path";
import { answerKey, BRIEFS } from "../src/lib/briefs";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { notesInput } from "../src/lib/notes";
import { answered } from "../src/lib/notes-hive";
import { acceptedWrite, notesInputHash, readRecord } from "../src/lib/notes-record";
import { noteChunks } from "../src/lib/notes-store";
import { readReply } from "../src/lib/notes-write-check";
import { compareReading, EMPTY_READING } from "../src/lib/notes-reading";
import { readSavedReading, unsupportedFacts } from "../src/lib/notes-evidence";

nextEnv.loadEnvConfig(process.cwd(), true);

// Checks, at no cost, that every fact a brief tests is supported by the finished visible record of
// everyone in its answer key: the CRM's own fields, or an accepted note for the person's current
// facts, stored as accepted, whose saved blind reading, compared with the plan again for lost facts
// only (the checks changed under the same prompt), holds each planned fact.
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
    const record = await readRecord(rawDir, personId);
    const good = record && acceptedWrite(record);
    if (!good || good.inputHash !== notesInputHash(input)) {
      records.set(personId, { holds: new Set(), why: [good ? "the accepted notes were written from other facts" : "no accepted notes"] });
      continue;
    }
    const written = readReply(good, input);
    const seqs = input.notes.map((note) => note.seq);
    const reads = (good.readings ?? []).filter(answered).map((call) => readSavedReading(call, seqs));
    const reading = reads.find((read) => read.ok);
    if (!written.ok || !reading?.ok) {
      const why = !written.ok
        ? `the accepted reply no longer reads as notes: ${written.problems.join("; ")}`
        : reads.length === 0
          ? "the accepted notes were never read back"
          : `no saved reading of the accepted notes can be used: ${reads.flatMap((read) => (read.ok ? [] : read.problems)).join("; ")}`;
      records.set(personId, { holds: new Set(), why: [why] });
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
      const lost = compareReading(reading.readings.get(note.seq) ?? EMPTY_READING, note, input.name).filter((finding) => finding.problem === "lost");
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
