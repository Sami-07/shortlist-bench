import nextEnv from "@next/env";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { BRIEFS } from "../src/lib/briefs";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { describeFact, notesInput, notesSample, type NoteInput } from "../src/lib/notes";
import { readRecord, readReply } from "../src/lib/notes-job";
import { scanNote, type ScanFinding } from "../src/lib/notes-scan";
import { compareReading, runSpotCheck, type SpotFinding, type SpotNote, type SpotReading } from "../src/lib/notes-spot-check";
import { usd } from "../src/lib/spend";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm notes:check (--sample | --people 3,5,8) --budget <dollars> --out <page.html> [--picks <picks.json>]\n" +
  "  Checks the stored notes for leaks with the rule-based scan and a Haiku spot check, measures\n" +
  "  their tokens and cost, and writes a page for reading them.\n" +
  "  --budget  the most the spot check may spend in total, across all its runs\n" +
  '  --picks   a json list of {"id": 58, "why": "..."} shown first on the page';
const { values } = parseArgs({
  options: {
    sample: { type: "boolean", default: false },
    people: { type: "string" },
    budget: { type: "string" },
    out: { type: "string" },
    picks: { type: "string" },
  },
});
const budget = Number(values.budget);
const listed = values.people?.split(",").map(Number) ?? [];
if (values.sample === (values.people !== undefined) || !(budget > 0) || !values.out || listed.some((id) => !Number.isInteger(id) || id < 1)) {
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
  for (let retry = 0; ; retry++) {
    const response = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2026-10-21", "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: text }] }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = await response.text();
    if ((response.status === 429 || response.status >= 500) && retry < 6) {
      await new Promise((resolve) => setTimeout(resolve, 2 ** retry * 1000));
      continue;
    }
    if (response.status !== 200) throw new Error(`count_tokens for ${model} failed: HTTP ${response.status}: ${body.slice(0, 300)}`);
    return CountReply.parse(JSON.parse(body)).input_tokens;
  }
}

type NoteReport = { input: NoteInput; text: string | null; scan: ScanFinding[]; spot: SpotFinding[] | null; reading: SpotReading | null };
type PersonReport = {
  id: number;
  name: string;
  pronoun: "she" | "he";
  record: { profile: string; pastSearches: string[] };
  notes: NoteReport[];
  hive: { calls: number; costUsd: number; promptTokens: number; completionTokens: number } | null;
  tokens: Record<string, number>;
};

const db = connectDatabase(databaseUrl.value);
try {
  const stored = await db.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirst();
  if (!stored) throw new Error("The database holds no firm; run pnpm generate first");
  const firm = generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS });
  const personIds = values.sample ? notesSample(firm, BRIEFS) : listed;
  const rawDir = join(process.cwd(), ".notes", `seed-${stored.seed}`);
  const companies = firm.visible.companies.map((company) => company.name);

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
    const good = record?.attempts.findLast((attempt) => readReply(attempt, input).ok);
    // The calls of the prompt that wrote the stored notes; earlier prompts' calls were trials.
    const paid = record?.attempts.filter((attempt) => attempt.promptVersion === good?.promptVersion && attempt.inputHash === good.inputHash) ?? [];
    const usage = good?.reply ? z.object({ usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }) }).parse(JSON.parse(good.reply.body)).usage : null;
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
        return { input: note, text, scan: text === null ? [] : scanNote(text, note, companies), spot: null, reading: null };
      }),
      hive: usage && {
        calls: paid.length,
        costUsd: paid.reduce((sum, attempt) => sum + (attempt.reply?.costUsd ?? 0), 0),
        promptTokens: usage.prompt_tokens,
        completionTokens: usage.completion_tokens,
      },
      tokens: {},
    });
  }

  const spotNotes: SpotNote[] = people.flatMap((person) =>
    person.notes.flatMap((note) =>
      note.text === null ? [] : [{ personId: person.id, seq: note.input.seq, name: person.name, writtenOn: note.input.writtenOn, kind: note.input.kind, text: note.text }],
    ),
  );
  console.log(`Spot-checking ${spotNotes.length} notes with Haiku`);
  const readings = await runSpotCheck(
    { db, fetch, apiKey: anthropic.value, cacheDir: join(rawDir, "spot-check"), job: { name: "notes-spot-check", budgetUsd: budget, log: console.log } },
    spotNotes,
  );
  for (const result of readings) {
    const note = people.find((person) => person.id === result.note.personId)?.notes.find((entry) => entry.input.seq === result.note.seq);
    if (!note) continue;
    note.reading = result.reading;
    note.spot = compareReading(result.reading, note.input);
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
  const tally = (findings: { problem: string; kind: string }[]) => {
    const counts = new Map<string, number>();
    for (const finding of findings) counts.set(`${finding.problem} ${finding.kind}`, (counts.get(`${finding.problem} ${finding.kind}`) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]);
  };
  const hivePeople = people.flatMap((person) => (person.hive ? [person.hive] : []));
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(values.length, 1);
  const hiveCost = mean(hivePeople.map((hive) => hive.costUsd));
  const callsPerPerson = mean(hivePeople.map((hive) => hive.calls));
  const spotSpent = await db
    .selectFrom("spend")
    .select((eb) => eb.fn.sum<number>(eb.fn.coalesce("cost_usd", "reserved_usd")).as("total"))
    .where("job", "=", "notes-spot-check")
    .executeTakeFirstOrThrow();
  const notesSpent = await db
    .selectFrom("spend")
    .select((eb) => eb.fn.sum<number>(eb.fn.coalesce("cost_usd", "reserved_usd")).as("total"))
    .where("job", "=", "notes")
    .executeTakeFirstOrThrow();

  const summary = [
    `${people.length} people, ${written.length} of ${notes.length} planned notes written.`,
    `Rule-based scan: ${scanFlagged.length} notes flagged (${pct(scanFlagged.length, written.length)}): ${tally(scanFlagged.flatMap((note) => note.scan)).map(([kind, count]) => `${kind} ${count}`).join(", ") || "none"}.`,
    `Haiku spot check: ${spotFlagged.length} notes flagged (${pct(spotFlagged.length, written.length)}): ${tally(spotFlagged.flatMap((note) => note.spot ?? [])).map(([kind, count]) => `${kind} ${count}`).join(", ") || "none"}. ${written.length - readings.length} notes could not be read.`,
    `Flagged by both: ${both.length}; by either: ${scanFlagged.length + spotFlagged.length - both.length}.`,
    `Notes model, per person: ${mean(hivePeople.map((hive) => hive.promptTokens)).toFixed(0)} input and ${mean(hivePeople.map((hive) => hive.completionTokens)).toFixed(0)} output tokens on the accepted call, ${callsPerPerson.toFixed(2)} calls, ${usd(hiveCost)} including retries.`,
    `Projected for 20,000 people: ${usd(hiveCost * 20_000)}, ${((callsPerPerson * 20_000) / 4 / 3600).toFixed(1)} hours of calls at 4 a second.`,
    ...COUNT_MODELS.map((model) => {
      const counts = people.map((person) => person.tokens[model] ?? 0).sort((a, b) => a - b);
      return `${model} tokens for a whole visible record with notes: mean ${mean(counts).toFixed(0)}, median ${counts[Math.floor(counts.length / 2)] ?? 0}, largest ${counts.at(-1) ?? 0}.`;
    }),
    `Spent in total: notes job ${usd(Number(notesSpent.total ?? 0))}, spot check ${usd(Number(spotSpent.total ?? 0))}.`,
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
} finally {
  await db.destroy();
}

function pct(part: number, whole: number): string {
  return `${whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10}%`;
}

function html(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function findingList(findings: { problem: string; kind: string; detail: string }[] | null, none: string): string {
  if (findings === null) return `<span class="warn">not read</span>`;
  if (findings.length === 0) return `<span class="ok">${none}</span>`;
  return `<ul>${findings.map((finding) => `<li class="bad">${html(finding.problem)} ${html(finding.kind)}: ${html(finding.detail)}</li>`).join("")}</ul>`;
}

function personSection(person: PersonReport, why: string | null): string {
  const bad = person.notes.some((note) => note.text === null || note.scan.length > 0 || (note.spot?.length ?? 0) > 0);
  const notes = person.notes
    .map((note) => {
      const words = note.text?.split(/\s+/).filter(Boolean).length ?? 0;
      return `<div class="note" id="p${person.id}n${note.input.seq}">
  <div class="meta">Note ${note.input.seq} · ${html(note.input.writtenOn)} · ${note.input.kind === "call" ? "call summary" : "note"} · ${html(note.input.recruiter.name)} · ${words} words</div>
  <div class="cols">
    <div><h4>Facts it should carry</h4><ul>${note.input.facts.map((fact) => `<li>${html(describeFact(fact, person.pronoun))}</li>`).join("")}</ul></div>
    <div><h4>The note as written</h4><p class="text">${note.text === null ? `<span class="bad">missing</span>` : html(note.text)}</p></div>
  </div>
  <div class="cols checks">
    <div><h4>Rule-based scan</h4>${note.text === null ? "" : findingList(note.scan, "nothing found")}</div>
    <div><h4>Haiku spot check</h4>${note.text === null ? "" : findingList(note.spot, "matches the plan")}</div>
  </div>
</div>`;
    })
    .join("\n");
  return `<section class="person${bad ? " has-problem" : ""}" id="p${person.id}">
<h3>${html(person.name)} <span class="id">person ${person.id}</span>${bad ? ` <span class="badge">problem</span>` : ""}</h3>
${why ? `<p class="why">Picked to show: ${html(why)}</p>` : ""}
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
.note { border-top: 1px dashed #ccc; padding: 0.5em 0; }
.meta { color: #555; font-size: 0.9em; }
.cols { display: grid; grid-template-columns: 1fr 1.6fr; gap: 1.5em; }
.checks { grid-template-columns: 1fr 1fr; font-size: 0.9em; }
h4 { margin: 0.5em 0 0.2em; font-size: 0.85em; text-transform: uppercase; color: #666; }
.text { white-space: pre-wrap; background: #f8f8f6; padding: 0.5em; border-radius: 4px; margin: 0; }
.ok { color: #15803d; } .bad { color: #b91c1c; } .warn { color: #b45309; }
ul { margin: 0.2em 0; padding-left: 1.2em; }
pre { white-space: pre-wrap; background: #f4f4f4; padding: 0.5em; font-size: 0.85em; }
</style></head><body>
<h1>Notes sample</h1>
<p>Each person below shows, note by note, the facts the note should carry in plain words, the note as the notes model wrote it, and what the two leak checks found. The rule-based scan looks for words that state a fact of a tested kind that the plan does not give, and for planned facts missing or blurred. The Haiku spot check reads the note without the plan and lists its facts, which are then compared with the plan. Both can raise false alarms; a person with any finding is marked "problem".</p>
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
