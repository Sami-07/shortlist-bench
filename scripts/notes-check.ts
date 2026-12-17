import nextEnv from "@next/env";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { Kysely } from "kysely";
import { z } from "zod";
import { BRIEFS } from "../src/lib/briefs";
import { connectDatabase, type Database } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { generateFirm, type Firm } from "../src/lib/firm";
import { ANTHROPIC_VERSION, sendWithRetry } from "../src/lib/http";
import { describeFact, notesInput, type NoteInput } from "../src/lib/notes";
import { answered } from "../src/lib/notes-hive";
import { notesSample } from "../src/lib/notes-job";
import { readRecord } from "../src/lib/notes-record";
import type { Finding } from "../src/lib/notes-reading";
import { scanNote, type ScanFinding } from "../src/lib/notes-scan";
import { runSpotCheck, spotFindings, type SpotNote } from "../src/lib/notes-spot-check";
import { randomFor, shuffle } from "../src/lib/random";
import { jobSpentUsd, usd } from "../src/lib/spend";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm notes:check (--sample | --people 3,5,8) --budget <dollars> --spot <count> --out <page.html> [--picks <picks.json>]\n" +
  "       pnpm notes:check --all --budget <dollars> --spot <count> --out <flagged.txt>\n" +
  "  Checks the stored notes with the word scan and a Haiku spot check, reports how often the\n" +
  "  notes job wrote people again and why, measures tokens and cost, and writes a page for reading them.\n" +
  "  --all     checks every stored note with the word scan and a fixed random --spot of them with the\n" +
  "            spot check, counts who has all their planned notes, and lists the flagged notes in --out\n" +
  "  --budget  the most the spot check may spend in total, across all its runs\n" +
  "  --spot    how many notes the spot check reads, a fixed random choice; the page marks the rest\n" +
  '  --picks   a json list of {"id": 58, "why": "..."} shown first on the page';
const { values } = parseArgs({
  options: {
    sample: { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    people: { type: "string" },
    budget: { type: "string" },
    out: { type: "string" },
    picks: { type: "string" },
    spot: { type: "string" },
  },
});
const budget = Number(values.budget);
const spotCount = Number(values.spot);
const listed = values.people?.split(",").map(Number) ?? [];
const chosen = [values.sample, values.all, values.people !== undefined].filter(Boolean).length;
if (
  chosen !== 1 ||
  (values.all && values.picks !== undefined) ||
  !(budget > 0) ||
  !Number.isInteger(spotCount) ||
  spotCount < 1 ||
  !values.out ||
  listed.some((id) => !Number.isInteger(id) || id < 1)
) {
  console.error(usage);
  process.exit(1);
}
const out = values.out;
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
const anthropic = readProviderEnv("anthropic", process.env);
if (!databaseUrl.ok || !anthropic.ok) {
  for (const env of [databaseUrl, anthropic]) if (!env.ok) console.error(env.problem);
  process.exit(1);
}
const Picks = z.array(z.object({ id: z.number(), why: z.string() }));
const picks = values.picks ? Picks.parse(JSON.parse(await readFile(values.picks, "utf8"))) : [];

const COUNT_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5"] as const;
const CountReply = z.object({ input_tokens: z.number() });

// Token counting is free, and gives the input tokens of a message holding the record.
async function countTokens(model: string, text: string, apiKey: string): Promise<number> {
  const reply = await sendWithRetry(
    fetch,
    "https://api.anthropic.com/v1/messages/count_tokens",
    { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
    JSON.stringify({ model, messages: [{ role: "user", content: text }] }),
    { retries: 6, retryOn: (status) => status === 429 || status >= 500, timeoutMs: 30_000 },
  );
  if (reply.status !== 200) throw new Error(`count_tokens for ${model} failed: HTTP ${reply.status}`);
  return CountReply.parse(JSON.parse(reply.text)).input_tokens;
}

// spot is null for a note the spot check did not read: one outside its random choice, or one it
// could not read.
type NoteReport = { input: NoteInput; text: string | null; scan: ScanFinding[]; spot: Finding[] | null; chosen: boolean };
type Usage = { prompt_tokens: number; completion_tokens: number };
type PersonReport = {
  id: number;
  name: string;
  pronoun: "she" | "he";
  record: { profile: string; pastSearches: string[] };
  notes: NoteReport[];
  // The calls under the newest prompt and facts; earlier prompts' calls were trials. A person it never
  // accepted keeps the notes an earlier prompt wrote.
  hive: { accepted: boolean; writes: number; reads: number; costUsd: number; write: Usage | null; read: Usage | null; sentBack: string[][]; startedAt: string[] } | null;
  tokens: Record<string, number>;
};

const UsageReply = z.object({ usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }) });
const usageOf = (body: string | undefined): Usage | null => {
  if (body === undefined) return null;
  const parsed = UsageReply.safeParse(JSON.parse(body));
  return parsed.success ? parsed.data.usage : null;
};

const db = connectDatabase(databaseUrl.value);
try {
  const stored = await db.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirst();
  if (!stored) throw new Error("The database holds no firm; run pnpm generate first");
  const firm = generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS });
  const personIds = values.sample ? notesSample(firm, BRIEFS) : listed;
  const rawDir = join(process.cwd(), ".notes", `seed-${stored.seed}`);
  const companies = firm.visible.companies.map((company) => company.name);

  if (values.all) {
    await checkEveryone(db, firm, rawDir, companies, anthropic.value);
  } else {
    const chunks = await db
      .selectFrom("visible.chunk")
      .select(["person_id", "kind", "note_seq", "body"])
      .where("person_id", "in", personIds)
      .orderBy("person_id")
      .orderBy("id")
      .execute();

    const people: PersonReport[] = [];
    for (const id of personIds) {
      const input = notesInput(firm, id);
      const own = chunks.filter((chunk) => chunk.person_id === id);
      const record = await readRecord(rawDir, id);
      const latest = record?.attempts.at(-1);
      // Calls Hive never answered used no one's tries, but they count in what was spent.
      const tried = record?.attempts.filter((attempt) => attempt.promptVersion === latest?.promptVersion && attempt.inputHash === latest.inputHash) ?? [];
      const paid = tried.filter(answered);
      const good = paid.findLast((attempt) => attempt.problems?.length === 0);
      const allReadings = tried.flatMap((attempt) => attempt.readings ?? []);
      const readings = allReadings.filter(answered);
      people.push({
        id,
        name: input.name,
        pronoun: input.pronoun,
        record: {
          profile: own.find((chunk) => chunk.kind === "profile")?.body ?? "",
          pastSearches: own.filter((chunk) => chunk.kind === "past_search").map((chunk) => chunk.body),
        },
        notes: input.notes.map((note) => {
          const body = own.find((chunk) => chunk.kind === "note" && chunk.note_seq === note.seq)?.body ?? null;
          const text = body === null ? null : body.slice(body.indexOf("\n") + 1);
          return { input: note, text, scan: text === null ? [] : scanNote(text, note, input, companies), spot: null, chosen: false };
        }),
        hive: latest
          ? {
              accepted: good !== undefined,
              writes: paid.length,
              reads: readings.length,
              costUsd: [...tried, ...allReadings].reduce((sum, call) => sum + (call.reply?.costUsd ?? 0), 0),
              write: usageOf(good?.reply?.body),
              read: usageOf(good?.readings?.findLast((reading) => reading.reply)?.reply?.body),
              // A write accepted when --failed checked it again was still sent back the first time.
              sentBack: paid.flatMap((attempt) => (attempt.firstProblems ? [attempt.firstProblems] : attempt === good ? [] : [attempt.problems ?? [attempt.error ?? "no reply was saved"]])),
              startedAt: [...paid, ...readings].map((call) => call.startedAt),
            }
          : null,
        tokens: {},
      });
    }

    const allNotes: SpotNote[] = people.flatMap((person) =>
      person.notes.flatMap((note) =>
        note.text === null ? [] : [{ personId: person.id, seq: note.input.seq, name: person.name, writtenOn: note.input.writtenOn, kind: note.input.kind, text: note.text }],
      ),
    );
    // A fixed choice, so a rerun reads the same notes and finds their readings on disk.
    shuffle(randomFor(stored.seed, "notes-spot-check"), allNotes);
    const spotNotes = allNotes.slice(0, spotCount);
    for (const spotNote of spotNotes) {
      const note = people.find((person) => person.id === spotNote.personId)?.notes.find((entry) => entry.input.seq === spotNote.seq);
      if (note) note.chosen = true;
    }
    console.log(`Spot-checking ${spotNotes.length} of ${allNotes.length} notes with Haiku`);
    const { results: readings, unread } = await runSpotCheck(
      { db, fetch, apiKey: anthropic.value, cacheDir: join(rawDir, "spot-check"), job: { name: "notes-spot-check", budgetUsd: budget, log: console.log } },
      spotNotes,
    );
    for (const result of readings) {
      const note = people.find((person) => person.id === result.note.personId)?.notes.find((entry) => entry.input.seq === result.note.seq);
      if (note) note.spot = spotFindings(result.reading, note.input, result.note.name);
    }

    console.log("Counting the tokens of each visible record");
    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < people.length) {
          const person = people[next++];
          if (!person) return;
          const text = [person.record.profile, ...person.record.pastSearches, ...person.notes.flatMap((note) => (note.text === null ? [] : [note.text]))].join("\n\n");
          for (const model of COUNT_MODELS) person.tokens[model] = await countTokens(model, text, anthropic.value);
        }
      }),
    );

    const notes = people.flatMap((person) => person.notes);
    const written = notes.filter((note) => note.text !== null);
    const scanFlagged = written.filter((note) => note.scan.length > 0);
    const spotFlagged = written.filter((note) => (note.spot?.length ?? 0) > 0);
    const both = written.filter((note) => note.scan.length > 0 && (note.spot?.length ?? 0) > 0);
    const tally = (findings: string[]) => {
      const counts = new Map<string, number>();
      for (const finding of findings) counts.set(finding, (counts.get(finding) ?? 0) + 1);
      return [...counts].sort((a, b) => b[1] - a[1]).map(([kind, count]) => `${kind} ${count}`).join(", ") || "none";
    };
    const facts = notes.flatMap((note) => note.input.facts);
    const hivePeople = people.flatMap((person) => (person.hive ? [person.hive] : []));
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(values.length, 1);
    const hiveCost = mean(hivePeople.map((hive) => hive.costUsd));
    const callsPerPerson = mean(hivePeople.map((hive) => hive.writes + hive.reads));
    const sentBack = hivePeople.flatMap((hive) => hive.sentBack.flat());
    // What kind of problem sent a draft back, without the note number or detail.
    const reasonKind = (reason: string) =>
      reason
        .replace(/^note \d+: /, "")
        .replace(/^(added|lost|missing) ([a-z ]+?)(: .*)?$/, "$1 $2")
        .replace(/^note \d+ has \d+ words$/, "wrong length")
        .replace(/^expected .*/, "wrong notes in the reply");
    const starts = hivePeople.flatMap((hive) => hive.startedAt.map((at) => Date.parse(at))).sort((a, b) => a - b);
    const callsMade = starts.length;
    const seconds = ((starts.at(-1) ?? 0) - (starts[0] ?? 0)) / 1000;
    const spotCost = mean(readings.map((result) => result.costUsd));

    const summary = [
      `${people.length} people, ${written.length} of ${notes.length} planned notes written.`,
      `Wording: ${facts.filter((fact) => fact.say === "plain").length} of ${facts.length} facts (${pct(facts.filter((fact) => fact.say === "plain").length, facts.length)}) were meant to be said plainly, the rest in other words.`,
      `Writes under the newest prompt: ${hivePeople.filter((hive) => hive.accepted && hive.writes === 1).length} of ${hivePeople.length} people accepted on the first write, ${hivePeople.filter((hive) => hive.accepted && hive.writes > 1).length} accepted after writing again (${hivePeople.filter((hive) => hive.accepted && hive.writes > 2).length} more than twice), ${hivePeople.filter((hive) => !hive.accepted).length} never accepted, who keep notes an earlier prompt wrote, and ${people.length - hivePeople.length} never written; a mean of ${mean(hivePeople.map((hive) => hive.writes)).toFixed(2)} writes and ${mean(hivePeople.map((hive) => hive.reads)).toFixed(2)} blind readings per person.`,
      `Why drafts were sent back (by the reply check, the word scan or the blind reading): ${tally(sentBack.map(reasonKind))}.`,
      `Word scan of the stored notes: ${scanFlagged.length} notes flagged (${pct(scanFlagged.length, written.length)}): ${tally(scanFlagged.flatMap((note) => note.scan.map((finding) => `${finding.problem} ${finding.kind}`)))}.`,
      `Haiku spot check of a fixed random ${spotNotes.length} of the ${written.length} stored notes: ${spotFlagged.length} flagged (${pct(spotFlagged.length, spotNotes.length)}): ${tally(spotFlagged.flatMap((note) => (note.spot ?? []).map((finding) => `${finding.problem} ${finding.kind}`)))}. ${unread} notes could not be read.`,
      `Flagged by both: ${both.length}; by either: ${scanFlagged.length + spotFlagged.length - both.length}.`,
      `Notes model, per person: ${mean(hivePeople.flatMap((hive) => (hive.write ? [hive.write.prompt_tokens] : []))).toFixed(0)} input and ${mean(hivePeople.flatMap((hive) => (hive.write ? [hive.write.completion_tokens] : []))).toFixed(0)} output tokens to write, ${mean(hivePeople.flatMap((hive) => (hive.read ? [hive.read.prompt_tokens] : []))).toFixed(0)} input and ${mean(hivePeople.flatMap((hive) => (hive.read ? [hive.read.completion_tokens] : []))).toFixed(0)} output tokens to read back; ${callsPerPerson.toFixed(2)} calls and ${usd(hiveCost)} including rewrites and readings.`,
      `Projected for 20,000 people: ${usd(hiveCost * 20_000)}, and ${Math.round(callsPerPerson * 20_000).toLocaleString("en-US")} calls, which take ${((callsPerPerson * 20_000) / 4 / 3600).toFixed(1)} hours at the job's 4 calls a second. This run made ${callsMade} calls in ${Math.round(seconds)} seconds, ${(callsMade / Math.max(seconds, 1)).toFixed(2)} a second.`,
      `Haiku spot check: ${usd(spotCost)} a note.`,
      ...COUNT_MODELS.map((model) => {
        const counts = people.map((person) => person.tokens[model] ?? 0).sort((a, b) => a - b);
        return `${model} tokens for a whole visible record with notes: mean ${mean(counts).toFixed(0)}, median ${counts[Math.floor(counts.length / 2)] ?? 0}, largest ${counts.at(-1) ?? 0}.`;
      }),
      `Spent in total: notes job ${usd(await jobSpentUsd(db, "notes"))}, spot check ${usd(await jobSpentUsd(db, "notes-spot-check"))}.`,
    ];
    for (const line of summary) console.log(line);

    const picked = picks.flatMap((pick) => people.filter((person) => person.id === pick.id).map((person) => ({ person, why: pick.why })));
    const rest = people.filter((person) => !picks.some((pick) => pick.id === person.id));
    const problems = people.flatMap((person) =>
      person.notes.filter((note) => note.text === null || note.scan.length > 0 || (note.spot?.length ?? 0) > 0).map((note) => ({ person, note })),
    );
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, page(summary, picked, rest, problems));
    console.log(`Wrote ${out}`);
  }
} finally {
  await db.destroy();
}

// The firm-wide check: every stored note through the word scan, a fixed random part of them
// through the spot check, and the flagged notes listed for reading by hand. It reads no raw
// responses, counts no tokens and draws no page.
async function checkEveryone(db: Kysely<Database>, firm: Firm, rawDir: string, companies: string[], apiKey: string): Promise<void> {
  const rows = await db.selectFrom("visible.chunk").select(["person_id", "note_seq", "body"]).where("kind", "=", "note").execute();
  const stored = new Map<number, Map<number, string>>();
  for (const row of rows) {
    if (row.note_seq === null) continue;
    const notes = stored.get(row.person_id) ?? new Map<number, string>();
    notes.set(row.note_seq, row.body.slice(row.body.indexOf("\n") + 1));
    stored.set(row.person_id, notes);
  }
  const lacking = firm.people.filter((person) => !(firm.notePlans[person.id - 1] ?? []).every((note) => stored.get(person.id)?.has(note.seq))).map((person) => person.id);

  type Checked = { personId: number; name: string; pronoun: "she" | "he"; input: NoteInput; text: string; scan: ScanFinding[]; spot: Finding[] | null };
  const checked: Checked[] = [];
  for (const [personId, notes] of stored) {
    const person = notesInput(firm, personId);
    for (const input of person.notes) {
      const text = notes.get(input.seq);
      if (text !== undefined) checked.push({ personId, name: person.name, pronoun: person.pronoun, input, text, scan: scanNote(text, input, person, companies), spot: null });
    }
  }
  // Each note's place in the choice comes from its own random stream, so the choice stays the same
  // as notes are added, and a rerun finds its readings on disk.
  const rank = (note: Checked) => randomFor(firm.seed, "notes-spot-check", note.personId, note.input.seq).next();
  const chosen = [...checked].sort((a, b) => rank(a) - rank(b)).slice(0, spotCount);
  console.log(`Spot-checking ${chosen.length} of ${checked.length} stored notes with Haiku`);
  const spotNotes: SpotNote[] = chosen.map((note) => ({
    personId: note.personId,
    seq: note.input.seq,
    name: note.name,
    writtenOn: note.input.writtenOn,
    kind: note.input.kind,
    text: note.text,
  }));
  const { results, unread } = await runSpotCheck(
    { db, fetch, apiKey, cacheDir: join(rawDir, "spot-check"), job: { name: "notes-spot-check", budgetUsd: budget, log: console.log } },
    spotNotes,
  );
  for (const result of results) {
    const note = chosen.find((entry) => entry.personId === result.note.personId && entry.input.seq === result.note.seq);
    if (note) note.spot = spotFindings(result.reading, note.input, note.name);
  }

  const tally = (findings: { problem: string; kind: string }[]) => {
    const counts = new Map<string, number>();
    for (const finding of findings) counts.set(`${finding.problem} ${finding.kind}`, (counts.get(`${finding.problem} ${finding.kind}`) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([kind, count]) => `${kind} ${count}`).join(", ") || "none";
  };
  const scanFlagged = checked.filter((note) => note.scan.length > 0);
  const spotRead = chosen.filter((note) => note.spot !== null);
  const spotFlagged = spotRead.filter((note) => (note.spot?.length ?? 0) > 0);
  const summary = [
    `${firm.people.length - lacking.length} of ${firm.people.length} people have all their planned notes; ${lacking.length} do not${lacking.length > 0 ? `: ${lacking.join(", ")}` : ""}.`,
    `Word scan of all ${checked.length} stored notes: ${scanFlagged.length} flagged (${pct(scanFlagged.length, checked.length)}): ${tally(scanFlagged.flatMap((note) => note.scan))}.`,
    `Haiku spot check of a fixed random ${chosen.length} of them: ${spotFlagged.length} of ${spotRead.length} read flagged (${pct(spotFlagged.length, spotRead.length)}): ${tally(spotFlagged.flatMap((note) => note.spot ?? []))}. ${unread} could not be read. Read the flagged notes by hand before taking this as a leak rate.`,
    `Spent in total: spot check ${usd(await jobSpentUsd(db, "notes-spot-check"))}.`,
  ];
  for (const line of summary) console.log(line);

  const entry = (note: Checked) =>
    [
      `person ${note.personId} ${note.name}, note ${note.input.seq} (${note.input.writtenOn}, ${note.input.kind === "call" ? "call summary" : "note"})`,
      "Facts it should carry:",
      ...(note.input.facts.length === 0 ? ["  none"] : note.input.facts.map((fact) => `  [${fact.say}] ${describeFact(fact, note.pronoun)}`)),
      "Note:",
      `  ${note.text.replace(/\n+/g, "\n  ")}`,
      ...note.scan.map((finding) => `Word scan: ${finding.problem} ${finding.kind}: ${finding.detail}`),
      ...(note.spot ?? []).map((finding) => `Spot check: ${finding.problem} ${finding.kind}: ${finding.detail}`),
    ].join("\n");
  await mkdir(dirname(out), { recursive: true });
  await writeFile(
    out,
    [
      ...summary,
      `\n== Flagged by the spot check (${spotFlagged.length}) ==\n`,
      ...spotFlagged.map(entry),
      `\n== Flagged by the word scan (${scanFlagged.length}) ==\n`,
      ...scanFlagged.map(entry),
    ].join("\n\n"),
  );
  console.log(`Wrote ${out}`);
}

function pct(part: number, whole: number): string {
  return `${whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10}%`;
}

function html(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function findingList(findings: { problem: string; kind: string; detail: string }[] | null, none: string, unread = "not read"): string {
  if (findings === null) return `<span class="warn">${unread}</span>`;
  if (findings.length === 0) return `<span class="ok">${none}</span>`;
  return `<ul>${findings.map((finding) => `<li class="bad">${html(finding.problem)} ${html(finding.kind)}: ${html(finding.detail)}</li>`).join("")}</ul>`;
}

function personSection(person: PersonReport, why: string | null): string {
  const bad = person.notes.some((note) => note.text === null || note.scan.length > 0 || (note.spot?.length ?? 0) > 0);
  const history = !person.hive
    ? `<p class="bad">No notes were ever written for this person.</p>`
    : !person.hive.accepted
      ? `<p class="bad">Written ${person.hive.writes} times with the newest prompt and never accepted, so the notes below are the ones an earlier prompt wrote. The drafts were sent back because: ${person.hive.sentBack.map((reasons) => html(reasons.join("; "))).join(" / ")}</p>`
      : person.hive.writes === 1
      ? `<p class="history">Accepted on the first write.</p>`
      : `<p class="history">Written ${person.hive.writes} times. Earlier drafts were sent back because: ${person.hive.sentBack.map((reasons) => html(reasons.join("; "))).join(" / ")}</p>`;
  const notes = person.notes
    .map((note) => {
      const words = note.text?.split(/\s+/).filter(Boolean).length ?? 0;
      return `<div class="note" id="p${person.id}n${note.input.seq}">
  <div class="meta">Note ${note.input.seq} · ${html(note.input.writtenOn)} · ${note.input.kind === "call" ? "call summary" : "note"} · ${html(note.input.recruiter.name)} · ${words} words · work topic: ${html(note.input.workTopic ?? "none")} · personal topic: ${html(note.input.smallTalk ?? "none")} · manner: ${html(note.input.manner)}</div>
  <div class="cols">
    <div><h4>Facts it should carry</h4><ul>${note.input.facts.map((fact) => `<li><span class="say ${fact.say}">${fact.say}</span> ${html(describeFact(fact, person.pronoun))}<div class="how">Writer told: ${html(fact.how)}</div></li>`).join("") || "<li>none: work topic, manner and personal topic only</li>"}</ul></div>
    <div><h4>The note as written</h4><p class="text">${note.text === null ? `<span class="bad">missing</span>` : html(note.text)}</p></div>
  </div>
  <div class="cols checks">
    <div><h4>Word scan</h4>${note.text === null ? "" : findingList(note.scan, "nothing found")}</div>
    <div><h4>Haiku spot check</h4>${note.text === null ? "" : findingList(note.spot, "matches the plan", note.chosen ? "could not be read" : "not spot-checked")}</div>
  </div>
</div>`;
    })
    .join("\n");
  return `<section class="person${bad ? " has-problem" : ""}" id="p${person.id}">
<h3>${html(person.name)} <span class="id">person ${person.id}</span>${bad ? ` <span class="badge">problem</span>` : ""}</h3>
${why ? `<p class="why">Picked to show: ${html(why)}</p>` : ""}
${history}
<details><summary>Visible record without notes</summary><pre>${html([person.record.profile, ...person.record.pastSearches].join("\n\n"))}</pre></details>
${notes}
</section>`;
}

function page(
  summary: string[],
  picked: { person: PersonReport; why: string }[],
  rest: PersonReport[],
  problems: { person: PersonReport; note: NoteReport }[],
): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Notes sample</title>
<style>
body { font: 15px/1.5 system-ui, sans-serif; max-width: 1100px; margin: 2em auto; padding: 0 1em; color: #222; }
h1 { margin-bottom: 0.2em; } h2 { margin-top: 2em; border-bottom: 2px solid #ddd; }
.person { border: 1px solid #ddd; border-radius: 8px; padding: 0.5em 1em; margin: 1.5em 0; }
.person.has-problem { border-color: #d97706; }
.id { color: #888; font-weight: normal; font-size: 0.8em; }
.badge { background: #d97706; color: #fff; border-radius: 4px; padding: 0 6px; font-size: 0.7em; vertical-align: middle; }
.why { color: #555; font-style: italic; }
.history { color: #555; font-size: 0.9em; }
.note { border-top: 1px dashed #ccc; padding: 0.5em 0; }
.meta { color: #555; font-size: 0.9em; }
.cols { display: grid; grid-template-columns: 1fr 1.6fr; gap: 1.5em; }
.checks { grid-template-columns: 1fr 1fr; font-size: 0.9em; }
h4 { margin: 0.5em 0 0.2em; font-size: 0.85em; text-transform: uppercase; color: #666; }
.text { white-space: pre-wrap; background: #f8f8f6; padding: 0.5em; border-radius: 4px; margin: 0; }
.say { display: inline-block; min-width: 4.5em; text-align: center; border-radius: 4px; font-size: 0.75em; padding: 0 4px; margin-right: 4px; }
.say.plain { background: #e5e7eb; color: #374151; } .say.indirect { background: #dbeafe; color: #1e40af; }
.how { color: #555; font-size: 0.85em; margin: 0.15em 0 0.4em 5.2em; }
.ok { color: #15803d; } .bad { color: #b91c1c; } .warn { color: #b45309; }
ul { margin: 0.2em 0; padding-left: 1.2em; }
pre { white-space: pre-wrap; background: #f4f4f4; padding: 0.5em; font-size: 0.85em; }
</style></head><body>
<h1>Notes sample</h1>
<p>Each person below shows, note by note, the facts the note should carry in plain words, the note as the notes model wrote it, and what the checks found.</p>
<p>Next to each fact, <span class="say plain">plain</span> means the note was asked to say it in the words a search would use, such as "would relocate to London". <span class="say indirect">indirect</span> means it was asked to say the same fact another way that a careful reader still takes in exactly one way, such as "happy to move to the UK, sister lives in Hackney". About a third of facts are plain. Company names, years, pay inside its band and the level of a title are always exact. Under each fact, "Writer told" is the instruction the notes model got for it: the hidden fact for pay is a band, and code picks the one figure inside it that the writer is told to give; indirect wording such as "the Lion City" for Singapore or "the most senior finance job" for CFO is asked for on purpose.</p>
<p>Every note here passed two checks inside the writing job before it was kept: a word scan for planned companies, years, pay figures and cities, and a blind reading by the same notes model, which saw the notes without their plan and listed their facts for code to compare with the plan. A person whose notes failed either was written again, and the line under their name says why. Below each note are two checks run afterwards: the same word scan, and, for a fixed random part of the notes, a reading by Claude Haiku, a different model family, which thinks before it answers, compared with the plan in the same way except that it counts only facts that leaked in or got lost, not sentences it finds unclear. The other notes are marked "not spot-checked". Both checks can raise false alarms; a person with any finding is marked "problem".</p>
<h2>Summary</h2>
<ul>${summary.map((line) => `<li>${html(line)}</li>`).join("")}</ul>
<h2>Notes with a finding (${problems.length})</h2>
<ul>${problems.map(({ person, note }) => `<li><a href="#p${person.id}n${note.input.seq}">${html(person.name)}, note ${note.input.seq}</a>: ${html([...note.scan.map((finding) => `scan: ${finding.problem} ${finding.kind}`), ...(note.spot ?? []).map((finding) => `spot check: ${finding.problem} ${finding.kind}`), ...(note.text === null ? ["missing"] : [])].join("; "))}</li>`).join("")}</ul>
<h2>Picked people (${picked.length})</h2>
${picked.map(({ person, why }) => personSection(person, why)).join("\n")}
<h2>Everyone else (${rest.length})</h2>
${rest.map((person) => personSection(person, null)).join("\n")}
</body></html>
`;
}
