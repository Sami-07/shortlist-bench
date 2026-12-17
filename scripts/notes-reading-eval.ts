import nextEnv from "@next/env";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { BRIEFS } from "../src/lib/briefs";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { FEMININE_FIRST_NAMES } from "../src/lib/firm-lists";
import { sendWithRetry } from "../src/lib/http";
import type { NoteInput } from "../src/lib/notes";
import { HIVE_URL, hiveRequest, NOTES_MODEL } from "../src/lib/notes-hive";
import { compareReading, readingPrompt } from "../src/lib/notes-reading";
import { scanNote } from "../src/lib/notes-scan";
import { runSpotCheck, spotFindings, type SpotNote } from "../src/lib/notes-spot-check";
import { MAX_READING_TOKENS, READING_TEMPERATURE, readReading } from "../src/lib/notes-write-check";
import { deepseekCostUsd } from "../src/lib/prices";
import { jobSpentUsd, paidCall, usd } from "../src/lib/spend";
import { READING_CASES, type ReadingCase } from "./notes-reading-cases";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm notes:eval --budget <dollars> [--haiku]\n" +
  "  Runs the notes job's blind reading over the fixed test set in scripts/notes-reading-cases.ts and\n" +
  "  reports how many notes with a known error it rejects and how many good notes it wrongly rejects,\n" +
  "  alone and together with the word scan, as the notes job uses them.\n" +
  "  Replies are kept on disk by request, so a rerun pays only for readings it has not made.\n" +
  "  --budget  the most this check may spend in total, across all its runs\n" +
  "  --haiku   measure the Haiku spot check instead, on the notes with a wrong, lost or added fact and\n" +
  "            the good notes; --budget is then the most the spot check may spend in total";
const { values } = parseArgs({ options: { budget: { type: "string" }, haiku: { type: "boolean", default: false } } });
const budget = Number(values.budget);
if (!(budget > 0)) {
  console.error(usage);
  process.exit(1);
}
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
const key = readProviderEnv(values.haiku ? "anthropic" : "deepseek", process.env);
if (!databaseUrl.ok || !key.ok) {
  for (const env of [databaseUrl, key]) if (!env.ok) console.error(env.problem);
  process.exit(1);
}

const JOB = "notes-reading-eval";
const CONCURRENCY = 8;
const Cached = z.object({ status: z.number(), text: z.string() });
const cacheDir = join(process.cwd(), ".notes", "reading-eval");
await mkdir(cacheDir, { recursive: true });
// Each note is read alone, as the only note about its person.
const noteOf = (testCase: ReadingCase): NoteInput => ({
  seq: 1,
  writtenOn: testCase.writtenOn,
  kind: testCase.kind,
  recruiter: { name: "", style: "", habits: [] },
  facts: testCase.facts.map((fact) => ({ ...fact, say: fact.say ?? "indirect", how: "" })),
  workTopic: null,
  smallTalk: testCase.smallTalk,
  manner: "",
  opening: "",
});
// The spot check is about facts that leaked in or got lost, so it is measured on the errors that
// include one, not on wording alone (how a fact was said, the ending, labels, case, unclear sentences).
const FACT_ERROR = /promotion|false first|step up|one day|wrong |\blost\b|adds |blur|not called pay|pay called only|outside the band|does not clearly say|does not pin down|ran the search|told as ended|turned into|implies|comments on an earlier|long run|denies|top of that function/i;

const db = connectDatabase(databaseUrl.value);
try {
  const stored = await db.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirst();
  if (!stored) throw new Error("The database holds no firm; run pnpm generate first");
  const companies = generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS }).visible.companies.map((company) => company.name);
  const job = { name: JOB, budgetUsd: budget, log: () => {} };
  const pct = (part: number, whole: number) => `${Math.round((part / Math.max(whole, 1)) * 1000) / 10}%`;
  if (values.haiku) {
    const cases = READING_CASES.filter((testCase) => testCase.error === null || FACT_ERROR.test(testCase.error));
    const notes: SpotNote[] = cases.map((testCase, i) => ({ personId: i + 1, seq: 1, name: testCase.name, writtenOn: testCase.writtenOn, kind: testCase.kind, text: testCase.text }));
    const run = await runSpotCheck(
      { db, fetch, apiKey: key.value, cacheDir: join(cacheDir, "haiku"), job: { name: "notes-spot-check", budgetUsd: budget, log: console.log } },
      notes,
    );
    const judged = run.results.flatMap((result) => {
      const testCase = cases[result.note.personId - 1];
      if (!testCase) return [];
      const findings = spotFindings(result.reading, noteOf(testCase), testCase.name).map((finding) => `${finding.problem} ${finding.kind}: ${finding.detail}`);
      return [{ testCase, findings, costUsd: result.costUsd }];
    });
    const bad = judged.filter((result) => result.testCase.error !== null);
    const good = judged.filter((result) => result.testCase.error === null);
    const missed = bad.filter((result) => result.findings.length === 0);
    const falseAlarms = good.filter((result) => result.findings.length > 0);
    console.log(`\nThe Haiku spot check, on ${judged.length} of ${cases.length} notes (${run.unread} not read):`);
    console.log(`Notes with a wrong, lost or added fact: ${bad.length - missed.length} of ${bad.length} caught (${pct(bad.length - missed.length, bad.length)}).`);
    console.log(`Good notes: ${falseAlarms.length} of ${good.length} flagged (${pct(falseAlarms.length, good.length)}).`);
    console.log("Missed errors:");
    for (const result of missed) console.log(`- ${result.testCase.error}`);
    console.log("False alarms:");
    for (const result of falseAlarms) console.log(`- ${result.testCase.name}, ${result.testCase.writtenOn}: ${result.findings.join("; ")}`);
    console.log(`\n${usd(judged.reduce((sum, result) => sum + result.costUsd, 0) / Math.max(judged.length, 1))} a note; the spot check has spent ${usd(await jobSpentUsd(db, "notes-spot-check"))} in total.`);
  } else {
    const judge = async (testCase: ReadingCase): Promise<{ reading: string[]; scan: string[] }> => {
      const note = noteOf(testCase);
      // Where a case does not record how its facts were to be worded, the scan cannot tell plain
      // words from words that should have been put another way.
      const wordingKnown = testCase.facts.every((fact) => fact.say !== undefined);
      const scan = scanNote(testCase.text, note, { name: testCase.name, pronoun: FEMININE_FIRST_NAMES.includes(testCase.name.split(" ")[0] ?? "") ? "she" : "he" }, companies)
        .filter((finding) => wordingKnown || finding.kind !== "plain words")
        .map((finding) => `${finding.problem} ${finding.kind}: ${finding.detail}`);
      const prompt = readingPrompt(testCase.name, [{ ...note, text: testCase.text }]);
      const { body, maxCostUsd } = hiveRequest(prompt, MAX_READING_TOKENS, READING_TEMPERATURE);
      const path = join(cacheDir, `${createHash("sha256").update(body).digest("hex").slice(0, 20)}.json`);
      const cached = await readFile(path, "utf8").then(
        (text) => Cached.parse(JSON.parse(text)),
        (error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
          throw error;
        },
      );
      const reply =
        cached ??
        (await paidCall(db, job, { provider: "deepseek", model: NOTES_MODEL, maxCostUsd }, async () => {
          const answer = await sendWithRetry(fetch, HIVE_URL, { authorization: `Bearer ${key.value}` }, body, {
            retries: 6,
            retryOn: (status) => status === 429,
            timeoutMs: 120_000,
          });
          if (answer.status !== 200) throw new Error(`HTTP ${answer.status}`);
          await writeFile(path, JSON.stringify(answer));
          const used = z.object({ usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }) }).safeParse(JSON.parse(answer.text));
          return { value: answer, costUsd: used.success ? deepseekCostUsd(used.data.usage) : maxCostUsd };
        }));
      const read = readReading({ startedAt: "", reply: { status: reply.status, body: reply.text, costUsd: 0 } }, { notes: [{ seq: 1 }] });
      if (!read.ok) return { reading: read.problems.map((problem) => `unusable reading: ${problem}`), scan };
      const reading = read.readings.get(1);
      if (!reading) return { reading: ["unusable reading: no reading of the note"], scan };
      return { reading: compareReading(reading, note, testCase.name).map((finding) => `${finding.problem} ${finding.kind}: ${finding.detail}`), scan };
    };

    const results: { testCase: ReadingCase; findings: { reading: string[]; scan: string[] } }[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        while (next < READING_CASES.length) {
          const testCase = READING_CASES[next++];
          if (testCase) results.push({ testCase, findings: await judge(testCase) });
        }
      }),
    );

    const bad = results.filter((result) => result.testCase.error !== null);
    const good = results.filter((result) => result.testCase.error === null);
    for (const [label, findings] of [
      ["The blind reading alone", (result: (typeof results)[number]) => result.findings.reading],
      ["The blind reading with the word scan", (result: (typeof results)[number]) => [...result.findings.reading, ...result.findings.scan]],
    ] as const) {
      const missed = bad.filter((result) => findings(result).length === 0);
      const falseAlarms = good.filter((result) => findings(result).length > 0);
      console.log(`\n${label}:`);
      console.log(`Notes with a known error: ${bad.length - missed.length} of ${bad.length} rejected (${pct(bad.length - missed.length, bad.length)}).`);
      console.log(`Good notes: ${falseAlarms.length} of ${good.length} wrongly rejected (${pct(falseAlarms.length, good.length)}).`);
      console.log("Missed errors:");
      for (const result of missed) console.log(`- ${result.testCase.error}`);
      console.log("False alarms:");
      for (const result of falseAlarms) console.log(`- ${result.testCase.name}, ${result.testCase.writtenOn}: ${findings(result).join("; ")}`);
    }
    console.log(`\nThis check has spent ${usd(await jobSpentUsd(db, JOB))} in total.`);
  }
} finally {
  await db.destroy();
}
