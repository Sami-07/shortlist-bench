import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { answerKey, BRIEFS } from "./briefs";
import type { Database } from "./db";
import { FULL_SIZE, generateFirm, writeFirm } from "./firm";
import { notesInput, notesPrompt, type NoteInput } from "./notes";
import { notesSample, runNotesJob, type NotesJobDeps } from "./notes-job";
import { readRecord } from "./notes-record";
import { saveNotes } from "./notes-store";
import type { NoteReading } from "./notes-reading";
import { spentUsd } from "./spend";
import { openCuttableTestDatabase, openTestDatabase } from "./test-database";

const firm = generateFirm({ seed: 1, size: 12, briefs: BRIEFS });
const people = [3, 5, 8];

const words = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(" ");
const planFor = (personId: number) => firm.notePlans[personId - 1] ?? [];
const inputFor = (personId: number) => notesInput(firm, personId);

// A note that shows the word scan every planned company, year, pay figure and city.
const faithfulText = (note: NoteInput, personId: number) =>
  [
    words(50),
    ...note.facts.flatMap((fact) => {
      switch (fact.kind) {
        case "seat":
          return [fact.company, String(fact.startYear), String(fact.endYear ?? fact.startYear)];
        case "candidacy":
          return [fact.company, String(fact.year)];
        case "company":
          return [fact.company];
        case "pay":
          return [fact.say === "plain" ? `$${fact.fromK}k` : `pay ${fact.fromK}`];
        case "relocation":
          return fact.cities;
        default:
          return [];
      }
    }),
    `p${personId}`,
  ].join(" ");
const goodNotes = (personId: number): Record<string, string> =>
  Object.fromEntries(inputFor(personId).notes.map((note) => [`note_${note.seq}`, faithfulText(note, personId)]));

// What a careful reader takes from a faithful note: exactly its planned facts.
const nothing: NoteReading = { jobs: [], relocation_places: [], job_search: "not stated", pay_k: [], next_roles: [], company_details: [], past_searches: [], step_up: [], implied_jobs: [], other: [], unclear_sentences: [] };
const DETAIL = { stage: "funding stage", ownership: "ownership", revenue: "revenue" } as const;
function faithfulReading(note: NoteInput): NoteReading {
  const reading = structuredClone(nothing);
  for (const fact of note.facts) {
    if (fact.kind === "seat") reading.jobs.push({ company: fact.company, function: fact.function, level: fact.level, start_year: fact.startYear, end_year: fact.endYear, current: fact.held === "now" });
    if (fact.kind === "relocation") reading.relocation_places.push(...fact.cities);
    if (fact.kind === "availability") reading.job_search = fact.availability;
    if (fact.kind === "pay") reading.pay_k.push(fact.fromK);
    if (fact.kind === "next seat") reading.next_roles.push({ function: fact.function, level: fact.level });
    if (fact.kind === "company") reading.company_details.push({ company: fact.company, detail: DETAIL[fact.attribute], value: fact.value });
    if (fact.kind === "candidacy") {
      reading.past_searches.push({ client: fact.company, function: fact.function, level: fact.level, year: fact.year, furthest_stage: fact.stage, placed: fact.reason === null, reason: fact.reason });
    }
  }
  return reading;
}
const readings = (personId: number, change: (reading: NoteReading) => NoteReading = (reading) => reading) =>
  JSON.stringify(Object.fromEntries(inputFor(personId).notes.map((note, i) => [`note_${note.seq}`, i === 0 ? change(faithfulReading(note)) : faithfulReading(note)])));
// The first note read as adding a fact the plan does not hold.
const addsAFact = (reading: NoteReading): NoteReading => ({ ...reading, next_roles: [...reading.next_roles, { function: "Sales", level: "SVP" }] });

// Hive's chat completions reply, in the shape recorded from a live call in docs/providers.md.
const hiveReply = (content: string, finishReason = "stop", promptTokens = 1000) =>
  new Response(
    JSON.stringify({
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finishReason }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: 400,
        total_tokens: promptTokens + 400,
        prompt_tokens_details: { cached_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: 0 },
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

type Reply = Response | Error;
type Call = { personId: number; role: "write" | "read"; user: string; body: Record<string, unknown> };
const callOf = (init: RequestInit | undefined): Call => {
  const body = z.looseObject({ messages: z.array(z.object({ role: z.string(), content: z.string() })) }).parse(JSON.parse(String(init?.body)));
  const user = body.messages.find((message) => message.role === "user")?.content ?? "";
  const person = firm.visible.people.find((candidate) => user.includes(`Person: ${candidate.name} `) || user.includes(`Notes about ${candidate.name}:`));
  if (!person) throw new Error("request for an unknown person");
  return { personId: person.id, role: user.startsWith("Notes about") ? "read" : "write", user, body };
};

// A fake Hive endpoint: each person's writes and readings are served in order from the scripts,
// then faithful notes and faithful readings.
// `down` stands in for an outage: whatever it returns is served instead, without using the scripts.
function fakeHive(writes: Record<number, Reply[]> = {}, reads: Record<number, Reply[]> = {}, down: (call: Call, init: RequestInit | undefined) => Reply | Promise<Response> | null = () => null) {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const call = callOf(init);
    calls.push(call);
    const outage = down(call, init);
    if (outage instanceof Error) throw outage;
    if (outage) return outage;
    const next = (call.role === "write" ? writes : reads)[call.personId]?.shift();
    if (next instanceof Error) throw next;
    if (next) return next;
    return hiveReply(call.role === "write" ? JSON.stringify(goodNotes(call.personId)) : readings(call.personId));
  };
  const of = (role: Call["role"], personId?: number) => calls.filter((call) => call.role === role && (personId === undefined || call.personId === personId));
  return { fetch, calls, writes: (personId?: number) => of("write", personId), reads: (personId?: number) => of("read", personId) };
}

// A wall clock that moves only when the job sleeps, or when a test moves it.
function fakeClock() {
  let time = Date.parse("2026-12-16T00:00:00Z");
  return {
    now: () => time,
    sleep: async (ms: number) => {
      time += ms;
      await new Promise((resolve) => setImmediate(resolve));
    },
    advance: (ms: number) => void (time += ms),
  };
}

describe("the notes job", () => {
  let db: Kysely<Database>;
  let rawDir: string;
  let lines: string[];
  beforeEach(async () => {
    db = await openTestDatabase();
    await writeFirm(db, firm, BRIEFS);
    rawDir = await mkdtemp(join(tmpdir(), "notes-"));
    lines = [];
  });
  afterEach(async () => {
    await db.destroy();
    await rm(rawDir, { recursive: true, force: true });
  });

  const deps = (fetch: typeof globalThis.fetch): NotesJobDeps => ({
    db,
    firm,
    fetch,
    apiKey: "test-key",
    rawDir,
    job: { name: "notes", budgetUsd: 1, log: (line) => lines.push(line) },
    sleep: async () => {},
  });
  const run = (fetch: typeof globalThis.fetch, options: { rewrite?: boolean; personIds?: number[] } = {}) =>
    runNotesJob(deps(fetch), { personIds: options.personIds ?? people, rewrite: options.rewrite ?? false, requestsPerSecond: 1000 });
  const storedNotes = async () =>
    db.selectFrom("visible.chunk").select(["person_id", "note_seq", "body"]).where("kind", "=", "note").orderBy("person_id").orderBy("note_seq").execute();

  it("writes each person's notes from one call, with thinking off and json mode, and records the spend", async () => {
    const hive = fakeHive();
    const report = await run(hive.fetch);

    expect(hive.writes().map((call) => call.personId).sort((a, b) => a - b)).toEqual(people);
    for (const call of [hive.writes()[0], hive.reads()[0]]) {
      expect(call?.body).toMatchObject({
        model: "deepseek-ai/deepseek-v4.1-flash-1214",
        reasoning_effort: "none",
        response_format: { type: "json_object" },
      });
    }
    expect(report.written.sort((a, b) => a - b)).toEqual(people);
    const notes = await storedNotes();
    expect(notes).toHaveLength(people.reduce((sum, id) => sum + planFor(id).length, 0));
    expect(notes.every((note) => note.body.endsWith(`p${note.person_id}`))).toBe(true);
    // 1,000 input tokens at $0.10 and 400 output tokens at $0.35 per million, per call: one
    // call writes a person's notes and one reads them back.
    expect(await spentUsd(db, "deepseek")).toBeCloseTo(6 * 0.00024, 10);
  });

  it("reads each person's notes back with a call that sees the notes and not their plan", async () => {
    const hive = fakeHive();
    await run(hive.fetch);

    expect(hive.reads().map((call) => call.personId).sort((a, b) => a - b)).toEqual(people);
    for (const call of hive.reads()) {
      for (const text of Object.values(goodNotes(call.personId))) expect(call.user).toContain(text);
      expect(JSON.stringify(call.body)).not.toContain("must carry");
      for (const note of inputFor(call.personId).notes) for (const fact of note.facts) expect(JSON.stringify(call.body)).not.toContain(fact.how);
    }
  });

  it("writes a person again when the reading adds or loses a fact, and keeps only notes that read back exactly", async () => {
    const lostFirst = (reading: NoteReading): NoteReading => ({ ...reading, jobs: [], past_searches: [], company_details: [], job_search: "not stated", pay_k: [], next_roles: [], relocation_places: [] });
    const hive = fakeHive(
      { 5: [hiveReply(JSON.stringify(Object.fromEntries(Object.entries(goodNotes(5)).map(([key, text]) => [key, `${text} first`]))))] },
      { 5: [hiveReply(readings(5, addsAFact))], 8: [hiveReply(readings(8, lostFirst))] },
    );
    const report = await run(hive.fetch);

    expect(hive.writes(5)).toHaveLength(2);
    expect(hive.writes(8)).toHaveLength(2);
    expect(hive.writes(3)).toHaveLength(1);
    expect(report.failed).toEqual([]);
    const notes = await storedNotes();
    expect(notes.some((note) => note.body.endsWith("first"))).toBe(false);
    expect(notes.filter((note) => note.person_id === 5)).toHaveLength(planFor(5).length);
  });

  it("tells a rewrite, after the first write's prompt, what was wrong with each note in words a writer can act on", async () => {
    const first = inputFor(3).name.split(" ")[0] ?? "";
    const lowercased = goodNotes(3);
    lowercased.note_1 = `${first.toLowerCase()} ${lowercased.note_1 ?? ""}`;
    // Note 4 is told to open with the first name, note 1 with the personal topic.
    lowercased.note_4 = `${first.toLowerCase()} ${lowercased.note_4 ?? ""}`;
    const hive = fakeHive({ 3: [hiveReply(JSON.stringify(lowercased))] }, { 5: [hiveReply(readings(5, addsAFact))] });
    await run(hive.fetch);

    for (const personId of people) expect(hive.writes(personId)[0]?.user).toBe(notesPrompt(inputFor(personId)).user);
    const [scanned, read] = [hive.writes(3)[1]?.user ?? "", hive.writes(5)[1]?.user ?? ""];
    expect(scanned.startsWith(notesPrompt(inputFor(3)).user)).toBe(true);
    expect(read.startsWith(notesPrompt(inputFor(5)).user)).toBe(true);
    const correction = (user: string, personId: number) => user.slice(notesPrompt(inputFor(personId)).user.length);
    expect(correction(scanned, 3)).toContain(`Note 1 wrote "${first.toLowerCase()}" for "${first}": write "${first}" with its capital letter every time, and do not begin the note with ${first}'s name.`);
    expect(correction(scanned, 3)).toContain(`Note 4 wrote "${first.toLowerCase()}" for "${first}": write "${first}" with its capital letter every time, as the note's first word too.`);
    expect(correction(read, 5)).toContain(`Note 1 reads as giving next role "SVP Sales", which is not what its facts give`);
    expect(correction(read, 5)).not.toMatch(/added|next role:/);
  });

  it("tells a rewrite that a wanted role written as sought reads as a job search, and what to write instead", async () => {
    const input = inputFor(3);
    const first = input.name.split(" ")[0] ?? "";
    const wanting = input.notes.find((note) => note.facts.some((fact) => fact.kind === "next seat") && !note.facts.some((fact) => fact.kind === "availability" && fact.availability === "actively looking"));
    if (!wanting) throw new Error("person 3 has no note with a wanted role and no active search");
    const seeking = goodNotes(3);
    seeking[`note_${wanting.seq}`] = `${seeking[`note_${wanting.seq}`] ?? ""} ${first} is seeking a VP Sales role.`;
    const hive = fakeHive({ 3: [hiveReply(JSON.stringify(seeking))] });
    await run(hive.fetch, { personIds: [3] });

    const correction = (hive.writes(3)[1]?.user ?? "").slice(notesPrompt(input).user.length);
    expect(correction).toContain(
      `Note ${wanting.seq} wrote "seeking a VP Sales role", which reads as ${first} hunting for a job, and nothing in its facts says so: give the role ${first} wants next only as the role ${input.pronoun} wants, with no hint of a search.`,
    );
  });

  it("tells a rewrite that revenue put another way came across with another figure than its wording instruction names", async () => {
    // Person 10's second note plans Marlton Labs' revenue of $10-50M, put another way.
    const narrower = goodNotes(10);
    narrower.note_2 = `${narrower.note_2 ?? ""} Marlton Labs does between ten and fifteen million dollars a year in sales.`;
    const hive = fakeHive({ 10: [hiveReply(JSON.stringify(narrower))] });
    await run(hive.fetch, { personIds: [10] });

    const correction = (hive.writes(10)[1]?.user ?? "").slice(notesPrompt(inputFor(10)).user.length);
    expect(correction).toContain(`In note 2, the company's yearly sales came across as "fifteen million": give exactly the amounts its wording instruction names, with no narrower range and no other figure.`);
  });

  it("with --rewrite, tells the first new write what the word scan now finds in the accepted notes, from this prompt or an older one", async () => {
    for (const [personId, promptVersion] of [[3, undefined], [4, "an older prompt"]] as const) {
      await run(fakeHive().fetch, { personIds: [personId] });
      const input = inputFor(personId);
      const first = input.name.split(" ")[0] ?? "";
      const record = await readRecord(rawDir, personId);
      const accepted = record?.attempts.find((attempt) => attempt.problems?.length === 0);
      if (!record || !accepted?.reply) throw new Error(`person ${personId} has no accepted reply`);
      const flawed = goodNotes(personId);
      flawed.note_1 = `${flawed.note_1 ?? ""} ${first} said it plainly.`;
      accepted.reply.body = await hiveReply(JSON.stringify(flawed)).text();
      accepted.promptVersion = promptVersion ?? accepted.promptVersion;
      await writeFile(join(rawDir, `0000${personId}.json`), JSON.stringify(record));

      const rewritten = fakeHive();
      await run(rewritten.fetch, { personIds: [personId], rewrite: true });
      expect((rewritten.writes(personId)[0]?.user ?? "").slice(notesPrompt(input).user.length), `person ${personId}`).toContain(`Note 1 wrote "said it plainly"`);
    }
  });

  it("tells a rewrite which part of a fact read back wrong, without the plain words of a fact meant to be put another way", async () => {
    const readingsWith = (personId: number, change: (reading: NoteReading, seq: number) => NoteReading) =>
      hiveReply(JSON.stringify(Object.fromEntries(inputFor(personId).notes.map((note) => [`note_${note.seq}`, change(faithfulReading(note), note.seq)]))));
    const hive = fakeHive(
      {},
      {
        // Person 11's first note plans a past search at Ploverlea Grid in 2015, put another way.
        11: [readingsWith(11, (reading, seq) => (seq === 1 ? { ...reading, past_searches: reading.past_searches.map((search) => ({ ...search, year: 2016 })) } : reading))],
        // Person 12's first note plans a job at Merrowstead Networks since 2023.
        12: [readingsWith(12, (reading, seq) => (seq === 1 ? { ...reading, jobs: reading.jobs.map((job) => ({ ...job, start_year: 2022 })) } : reading))],
        // Person 5's second note plans "settled" put another way, and the third a wanted role in the
        // writer's own words.
        5: [
          readingsWith(5, (reading, seq) =>
            seq === 2
              ? { ...reading, job_search: "open" }
              : seq === 3
                ? { ...reading, step_up: ["Longer term she wants to lead customer success next as a senior director"] }
                : reading,
          ),
        ],
      },
    );
    await run(hive.fetch, { personIds: [5, 11, 12] });

    const correction = (personId: number) => (hive.writes(personId)[1]?.user ?? "").slice(notesPrompt(inputFor(personId)).user.length);
    expect(correction(11)).toContain("In note 1, the past search at Ploverlea Grid read back with a different year:");
    expect(correction(11)).not.toMatch(/contacted|compensation|not what its facts give|did not come across/);
    expect(correction(12)).toContain("In note 1, the job at Merrowstead Networks read back with different years");
    expect(correction(12)).not.toMatch(/not what its facts give|did not come across/);
    expect(correction(5)).toContain("Note 2 reads as giving a job search other than the one its facts give");
    expect(correction(5)).not.toMatch(/"open"|"settled"/);
    expect(correction(5)).toContain("Note 3 reads as framing a level as a step up for Camille");
    expect(correction(5)).not.toMatch(/not among its facts/);
  });

  it("gives up after ten tries that read back wrong, says what was wrong, saves nothing for them and pays no more on a rerun", async () => {
    const wrong = () => hiveReply(readings(5, addsAFact));
    const hive = fakeHive({}, { 5: Array.from({ length: 10 }, wrong) });
    const report = await run(hive.fetch);

    expect(hive.writes(5)).toHaveLength(10);
    expect(report.failed.map((failure) => failure.personId)).toEqual([5]);
    expect(report.failed[0]?.problems).toHaveLength(10);
    expect(report.failed[0]?.problems[0]).toContain("added next role: SVP Sales");
    expect((await storedNotes()).some((note) => note.person_id === 5)).toBe(false);

    const again = fakeHive();
    await run(again.fetch);
    expect(again.calls).toHaveLength(0);
  });

  it("with retryFailed, gives a person whose latest round is used up one more round of ten each time, numbered 2, 3, and leaves everyone else alone", async () => {
    const wrong = () => hiveReply(readings(5, addsAFact));
    expect((await run(fakeHive({}, { 5: Array.from({ length: 10 }, wrong) }).fetch)).failed.map((failure) => failure.personId)).toEqual([5]);

    const second = fakeHive({}, { 5: Array.from({ length: 10 }, wrong) });
    const report = await runNotesJob(deps(second.fetch), { personIds: people, rewrite: false, retryFailed: true, requestsPerSecond: 1000 });
    expect(second.writes(5)).toHaveLength(10);
    expect(second.reads(5)).toHaveLength(10);
    expect(second.calls.every((call) => call.personId === 5)).toBe(true);
    expect(report.failed.map((failure) => [failure.personId, failure.retryable])).toEqual([[5, true]]);
    expect(report.failed[0]?.problems).toHaveLength(20);

    const third = fakeHive({}, { 5: Array.from({ length: 10 }, wrong) });
    const again = await runNotesJob(deps(third.fetch), { personIds: people, rewrite: false, retryFailed: true, requestsPerSecond: 1000 });
    expect(third.writes(5)).toHaveLength(10);
    expect(third.calls.every((call) => call.personId === 5)).toBe(true);
    expect(again.failed[0]?.problems).toHaveLength(30);
    expect((await readRecord(rawDir, 5))?.attempts.map((attempt) => attempt.round ?? 1)).toEqual([...Array(10).fill(1), ...Array(10).fill(2), ...Array(10).fill(3)]);

    const fourth = fakeHive();
    await run(fourth.fetch);
    expect(fourth.calls).toHaveLength(0);
  });

  it("with retryFailed, checks the writes of every earlier round again before the next round starts", async () => {
    const wrong = () => hiveReply(readings(5, addsAFact));
    await run(fakeHive({}, { 5: Array.from({ length: 10 }, wrong) }).fetch);
    await runNotesJob(deps(fakeHive({}, { 5: Array.from({ length: 10 }, wrong) }).fetch), { personIds: people, rewrite: false, retryFailed: true, requestsPerSecond: 1000 });
    // An older check rejected a first-round write for a reason the current checks no longer find.
    const record = await readRecord(rawDir, 5);
    const sixth = record?.attempts[5];
    if (!record || !sixth?.readings?.[0]?.reply) throw new Error("person 5 has no sixth write");
    sixth.readings[0].reply.body = await hiveReply(readings(5)).text();
    sixth.problems = ["note 1: added company: Ashbury Solutions"];
    await writeFile(join(rawDir, "00005.json"), JSON.stringify(record));

    const again = fakeHive();
    const report = await runNotesJob(deps(again.fetch), { personIds: people, rewrite: false, retryFailed: true, requestsPerSecond: 1000 });
    expect(again.calls).toHaveLength(0);
    expect(report.written).toEqual([5]);
  });

  it("with retryFailed, accepts at no cost a saved write that the current checks pass, and writes again only if none does", async () => {
    const wrong = () => hiveReply(readings(5, addsAFact));
    await run(fakeHive({}, { 5: Array.from({ length: 10 }, wrong) }).fetch);
    // An older check rejected the sixth write for a reason the current checks no longer find.
    const record = await readRecord(rawDir, 5);
    const sixth = record?.attempts[5];
    if (!record || !sixth?.readings?.[0]?.reply) throw new Error("person 5 has no sixth write");
    sixth.readings[0].reply.body = await hiveReply(readings(5)).text();
    sixth.problems = ["note 1: added company: Ashbury Solutions"];
    await writeFile(join(rawDir, "00005.json"), JSON.stringify(record));

    const again = fakeHive();
    const report = await runNotesJob(deps(again.fetch), { personIds: people, rewrite: false, retryFailed: true, requestsPerSecond: 1000 });
    expect(again.calls).toHaveLength(0);
    expect(report.written).toEqual([5]);
    expect(report.failed).toEqual([]);
    expect((await storedNotes()).filter((note) => note.person_id === 5)).toHaveLength(planFor(5).length);
  });

  it("with retryFailed, keeps the first round's problems of each write it checks again, and carries on a stopped round instead of starting another", async () => {
    const wrong = () => hiveReply(readings(5, addsAFact));
    const good = () => hiveReply(JSON.stringify(goodNotes(5)));
    const first = await run(fakeHive({}, { 5: Array.from({ length: 10 }, wrong) }).fetch);
    expect(first.failed.map((failure) => [failure.personId, failure.retryable])).toEqual([[5, true]]);
    const before = await readRecord(rawDir, 5);
    const stopped = fakeHive({ 5: [good(), good(), good(), good(), new Response("no credit", { status: 405 })] }, { 5: Array.from({ length: 4 }, wrong) });
    const second = await runNotesJob(deps(stopped.fetch), { personIds: [5], rewrite: false, retryFailed: true, requestsPerSecond: 1000 });
    expect(second.stopped?.message).toContain("out of credit");
    const after = await readRecord(rawDir, 5);
    expect(after?.attempts.slice(0, 10).map((attempt) => attempt.firstProblems)).toEqual(before?.attempts.map((attempt) => attempt.problems));

    const resumed = fakeHive({}, { 5: Array.from({ length: 10 }, wrong) });
    const report = await runNotesJob(deps(resumed.fetch), { personIds: [5], rewrite: false, retryFailed: true, requestsPerSecond: 1000 });
    expect(resumed.writes(5)).toHaveLength(6);
    expect(report.failed.map((failure) => failure.personId)).toEqual([5]);
    expect((await readRecord(rawDir, 5))?.attempts.filter((attempt) => attempt.reply?.status === 200).map((attempt) => attempt.round ?? 1)).toEqual([...Array(10).fill(1), ...Array(10).fill(2)]);
  });

  it("with rewrite and retryFailed, never takes acceptance away from a write it accepted", async () => {
    const wrong = () => hiveReply(readings(5, addsAFact));
    await run(fakeHive({}, { 5: Array.from({ length: 9 }, wrong) }).fetch);
    // The accepted tenth write no longer passes the word scan, so a rewrite writes person 5 again.
    const record = await readRecord(rawDir, 5);
    const tenth = record?.attempts[9];
    if (!record || tenth?.problems?.length !== 0 || !tenth.reply) throw new Error("person 5's tenth write was not accepted");
    tenth.reply.body = await hiveReply(JSON.stringify(Object.fromEntries(inputFor(5).notes.map((note) => [`note_${note.seq}`, words(50)])))).text();
    await writeFile(join(rawDir, "00005.json"), JSON.stringify(record));

    await runNotesJob(deps(fakeHive({}, { 5: Array.from({ length: 10 }, wrong) }).fetch), { personIds: [5], rewrite: true, retryFailed: true, requestsPerSecond: 1000 });
    expect((await readRecord(rawDir, 5))?.attempts[9]?.problems).toEqual([]);
  });

  it("gives a person who used four writes, all read back wrong, more writes on the next run", async () => {
    const wrong = () => hiveReply(readings(5, addsAFact));
    const good = () => hiveReply(JSON.stringify(goodNotes(5)));
    const hive = fakeHive({ 5: [good(), good(), good(), good(), new Response("no credit", { status: 405 })] }, { 5: [wrong(), wrong(), wrong(), wrong()] });
    expect((await run(hive.fetch)).stopped?.message).toContain("out of credit");

    const again = fakeHive();
    const report = await run(again.fetch);
    expect(again.writes(5)).toHaveLength(1);
    expect(report.written).toContain(5);
    expect(report.failed).toEqual([]);
  });

  it("writes again without paying for a reading when the word scan finds a planned company or year missing", async () => {
    const bare = Object.fromEntries(planFor(5).map((note) => [`note_${note.seq}`, words(60)]));
    const hive = fakeHive({ 5: [hiveReply(JSON.stringify(bare))] });
    const report = await run(hive.fetch);

    expect(hive.writes(5)).toHaveLength(2);
    expect(hive.reads(5)).toHaveLength(1);
    expect(report.failed).toEqual([]);
  });

  it("a job stopped after paying for notes but before reading them resumes with the reading alone", async () => {
    const hive = fakeHive({}, { 5: [new Response("no credit", { status: 405 })] });
    expect((await run(hive.fetch)).stopped?.message).toContain("out of credit");

    const again = fakeHive();
    const report = await run(again.fetch);
    expect(again.writes(5)).toHaveLength(0);
    expect(again.reads(5)).toHaveLength(1);
    expect(report.written).toContain(5);
  });

  it("never pays twice: a rerun makes no calls, and rebuilds lost notes from the stored raw responses", async () => {
    await run(fakeHive().fetch);
    const before = await storedNotes();
    await db.deleteFrom("visible.chunk").where("kind", "=", "note").where("person_id", "=", 5).execute();

    const hive = fakeHive();
    const report = await run(hive.fetch);

    expect(hive.calls).toHaveLength(0);
    expect(report.rebuilt).toEqual([5]);
    expect(await storedNotes()).toEqual(before);
    expect(await spentUsd(db, "deepseek")).toBeCloseTo(6 * 0.00024, 10);
  });

  it("continues where it stopped: a person already done is skipped when more people are asked for", async () => {
    await run(fakeHive().fetch, { personIds: [3] });
    const hive = fakeHive();
    await run(hive.fetch);

    expect(hive.calls.map((call) => call.personId).sort((a, b) => a - b)).toEqual([5, 5, 8, 8]);
  });

  it("retries blank, malformed, cut-off and wrong-length replies, and accepts only a good one", async () => {
    const short = Object.fromEntries(planFor(5).map((note) => [`note_${note.seq}`, words(12)]));
    const missingOne = Object.fromEntries(Object.entries(goodNotes(8)).slice(1));
    const hive = fakeHive({
      3: [hiveReply(""), hiveReply("{not json")],
      5: [hiveReply(JSON.stringify(short))],
      8: [hiveReply(JSON.stringify(missingOne)), hiveReply(JSON.stringify(goodNotes(8)), "length")],
    });
    const report = await run(hive.fetch);

    expect(hive.writes(3)).toHaveLength(3);
    expect(hive.writes(5)).toHaveLength(2);
    const first = inputFor(5).name.split(" ")[0] ?? "";
    expect(hive.writes(5)[1]?.user).toContain(
      `Note 1 had 12 words, and every note needs at least 50 whatever the voice: write it to its length line with more of the recruiter's impression of ${first} and the tone of the talk, adding no fact.`,
    );
    expect(hive.writes(8)).toHaveLength(3);
    expect(report.failed).toEqual([]);
    expect((await storedNotes()).every((note) => note.body.endsWith(`p${note.person_id}`))).toBe(true);
  });

  it("accepts a reply with every note plus an extra key, keeping only the planned notes", async () => {
    const hive = fakeHive({ 5: [hiveReply(JSON.stringify({ ...goodNotes(5), note_9: words(60) }))] });
    const report = await run(hive.fetch);

    expect(hive.writes(5)).toHaveLength(1);
    expect(report.failed).toEqual([]);
    expect((await storedNotes()).filter((note) => note.person_id === 5).map((note) => note.note_seq)).toEqual(planFor(5).map((note) => note.seq));
  });

  it("gives up on a person after ten bad replies, reports why, writes nothing for them and does not retry on a rerun", async () => {
    const bad = ["", "[]", "{not json", "", "", "", "", "", "", ""];
    const hive = fakeHive({ 5: bad.map((reply) => hiveReply(reply)) });
    const report = await run(hive.fetch);

    expect(report.failed).toEqual([{ personId: 5, problems: ["the reply is blank", "the reply is not notes json", "the reply is not valid json", ...Array.from({ length: 7 }, () => "the reply is blank")], retryable: true }]);
    expect((await storedNotes()).some((note) => note.person_id === 5)).toBe(false);

    const again = fakeHive();
    const rerun = await run(again.fetch);
    expect(again.calls).toHaveLength(0);
    expect(rerun.failed.map((failure) => failure.personId)).toEqual([5]);
  });

  it("counts a call whose reply never arrived as possibly billed, keeps it at its reserved maximum and retries it", async () => {
    const hive = fakeHive({ 5: [new Error("socket hang up")] });
    const report = await run(hive.fetch);

    expect(report.unansweredCalls).toBe(1);
    expect(report.failed).toEqual([]);
    expect(hive.writes(5)).toHaveLength(2);
    expect(await spentUsd(db, "deepseek")).toBeGreaterThan(6 * 0.00024 + 0.0001);
  });

  it("waits and retries when Hive says too many requests, without counting it as a bad reply", async () => {
    const tooMany = () => new Response("rate limited", { status: 429, headers: { "retry-after": "1" } });
    const hive = fakeHive({ 5: [tooMany(), tooMany(), tooMany()] });
    const report = await run(hive.fetch);

    expect(report.failed).toEqual([]);
    expect(hive.writes(5)).toHaveLength(4);
  });

  it("stops the whole job when the Hive account is out of credit", async () => {
    const hive = fakeHive({ 3: [new Response("no credit", { status: 405 })] });
    const report = await runNotesJob(deps(hive.fetch), { personIds: people, rewrite: false, requestsPerSecond: 1000, concurrency: 1 });
    expect(report.stopped?.message).toContain("out of credit");
    expect(hive.calls).toHaveLength(1);
  });

  it("rewrites people on purpose only when their notes came from an older prompt", async () => {
    await run(fakeHive().fetch);
    const same = fakeHive();
    expect((await run(same.fetch, { rewrite: true })).written).toEqual([]);
    expect(same.calls).toHaveLength(0);

    const record = await readRecord(rawDir, 5);
    if (!record) throw new Error("person 5 has no record");
    for (const attempt of record.attempts) attempt.promptVersion = "an older prompt";
    await writeFile(join(rawDir, "00005.json"), JSON.stringify(record));

    const kept = fakeHive();
    expect((await run(kept.fetch)).written).toEqual([]);
    expect(kept.calls).toHaveLength(0);

    const rewritten = fakeHive();
    const report = await run(rewritten.fetch, { rewrite: true });
    expect(report.written).toEqual([5]);
    expect(rewritten.writes().map((call) => call.personId)).toEqual([5]);
    expect(report.unchanged).toBe(2);
  });

  it("with --rewrite, writes again a person whose accepted notes no longer pass the word scan", async () => {
    await run(fakeHive().fetch);
    const record = await readRecord(rawDir, 5);
    const accepted = record?.attempts.find((attempt) => attempt.problems?.length === 0);
    if (!record || !accepted?.reply) throw new Error("person 5 has no accepted reply");
    const flawed = goodNotes(5);
    flawed.note_1 = `${flawed.note_1 ?? ""} She said it plainly.`;
    accepted.reply.body = await hiveReply(JSON.stringify(flawed)).text();
    await writeFile(join(rawDir, "00005.json"), JSON.stringify(record));

    const kept = fakeHive();
    expect((await run(kept.fetch)).written).toEqual([]);
    expect(kept.calls).toHaveLength(0);

    const rewritten = fakeHive();
    const report = await run(rewritten.fetch, { rewrite: true });
    expect(report.written).toEqual([5]);
    expect(rewritten.writes().map((call) => call.personId)).toEqual([5]);
    expect(report.unchanged).toBe(2);
  });

  it("pays once for a person listed twice", async () => {
    const hive = fakeHive();
    await run(hive.fetch, { personIds: [5, 5] });

    expect(hive.writes(5)).toHaveLength(1);
  });

  it("stops when a call costs more than was reserved, and keeps the paid reply so a rerun does not pay for it again", async () => {
    const hive = fakeHive({ 5: [hiveReply(JSON.stringify(goodNotes(5)), "stop", 100_000)] });
    expect((await run(hive.fetch, { personIds: [5] })).stopped?.message).toContain("was reserved");

    const again = fakeHive();
    const report = await run(again.fetch, { personIds: [5] });
    expect(again.writes(5)).toHaveLength(0);
    expect(report.written).toEqual([5]);
  });

  it("stops without making the call, and counts nothing spent, when the raw responses cannot be saved first", async () => {
    await mkdir(join(rawDir, "00005.json.tmp"));
    const hive = fakeHive();
    expect((await run(hive.fetch, { personIds: [5] })).stopped?.message).toContain("Cannot save the raw responses of person 5");

    expect(hive.calls).toHaveLength(0);
    expect(await spentUsd(db, "deepseek")).toBe(0);
  });

  it("skips a person whose saved record is damaged, writes everyone else and lists them at the end", async () => {
    await writeFile(join(rawDir, "00005.json"), "{not json");
    const hive = fakeHive();
    const report = await run(hive.fetch);

    expect(report.written.sort((a, b) => a - b)).toEqual([3, 8]);
    expect(report.failed).toEqual([{ personId: 5, problems: [expect.stringContaining("damaged")], retryable: false }]);
    expect(hive.calls.some((call) => call.personId === 5)).toBe(false);
  });

  it("skips a person whose accepted reply no longer passes the rules, and carries on", async () => {
    await run(fakeHive().fetch);
    const record = await readRecord(rawDir, 5);
    const accepted = record?.attempts.find((attempt) => attempt.problems?.length === 0);
    if (!record || !accepted?.reply) throw new Error("person 5 has no accepted reply");
    const short = Object.fromEntries(planFor(5).map((note) => [`note_${note.seq}`, words(12)]));
    accepted.reply.body = await hiveReply(JSON.stringify(short)).text();
    await writeFile(join(rawDir, "00005.json"), JSON.stringify(record));

    const hive = fakeHive();
    const report = await run(hive.fetch);
    expect(report.failed).toEqual([{ personId: 5, problems: [expect.stringContaining("no longer reads as notes")], retryable: false }]);
    expect(report.unchanged).toBe(2);
    expect(hive.calls).toHaveLength(0);
  });

  it("uses no one's tries on a 408, 429 or 5xx, caps a long retry-after, and keeps response bodies out of what it reports", async () => {
    const waits: number[] = [];
    const failing = (status: number) => new Response("secret body text", { status });
    const hive = fakeHive({ 5: [new Response("slow down", { status: 429, headers: { "retry-after": "86400" } }), failing(500), failing(408), failing(502), failing(503)] });
    const report = await runNotesJob(
      { ...deps(hive.fetch), sleep: async (ms) => void waits.push(ms) },
      { personIds: [5], rewrite: false, requestsPerSecond: 1000 },
    );

    expect(Math.max(...waits)).toBeLessThanOrEqual(60_000);
    expect(report.failed).toEqual([]);
    expect(report.written).toEqual([5]);
    expect(hive.writes(5)).toHaveLength(6);
    expect(JSON.stringify(report)).not.toContain("secret");
  });

  it("stores every note chunk in person order, at no cost, once a run has covered everyone", async () => {
    const everyone = firm.people.map((person) => person.id);
    await run(fakeHive().fetch, { personIds: [9, 10, 11, 12] });
    const partly = await run(fakeHive().fetch, { personIds: everyone.filter((id) => id < 9).reverse() });
    expect(partly.reordered).toBe(false);
    const contents = await storedNotes();

    const hive = fakeHive();
    const report = await run(hive.fetch, { personIds: everyone });

    expect(hive.calls).toHaveLength(0);
    expect(report.reordered).toBe(true);
    const inIdOrder = await db.selectFrom("visible.chunk").select(["person_id", "note_seq", "body"]).where("kind", "=", "note").orderBy("id").execute();
    expect(inIdOrder).toEqual(contents);
    expect((await run(fakeHive().fetch, { personIds: everyone })).reordered).toBe(false);
  });

  it("never takes a lock that holds no process id as dead, and takes over one whose process has ended", async () => {
    await writeFile(join(rawDir, ".lock"), "");
    await expect(run(fakeHive().fetch)).rejects.toThrow("does not hold a process id");

    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    await writeFile(join(rawDir, ".lock"), String(ended));
    await expect(run(fakeHive().fetch)).resolves.toMatchObject({ failed: [] });
  });

  it("refuses to start while another notes job holds the same folder", async () => {
    let release = () => {};
    let started = () => {};
    const firstCall = new Promise<void>((resolve) => (started = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow: typeof globalThis.fetch = async (url, init) => {
      started();
      await held;
      return fakeHive().fetch(url, init);
    };
    const first = run(slow, { personIds: [3] });
    await firstCall;

    await expect(run(fakeHive().fetch)).rejects.toThrow("Another notes job");
    release();
    await first;
    await expect(run(fakeHive().fetch)).resolves.toMatchObject({ failed: [] });
  });

  it("pauses the whole job while Hive is down and carries on when it is back, using no one's tries", async () => {
    const clock = fakeClock();
    const backAt = clock.now() + 10 * 60_000;
    const hive = fakeHive({}, {}, () => (clock.now() < backAt ? new TypeError("fetch failed") : null));
    const report = await runNotesJob({ ...deps(hive.fetch), ...clock }, { personIds: people, rewrite: false, requestsPerSecond: 1000 });

    expect(report.stopped).toBeNull();
    expect(report.failed).toEqual([]);
    expect(report.written.sort((a, b) => a - b)).toEqual(people);
    // The calls in flight when it went down, then one trial call at a time, further apart each time.
    expect(report.unansweredCalls).toBeLessThanOrEqual(people.length + 15);
    expect(hive.calls).toHaveLength(report.unansweredCalls + 2 * people.length);
    expect(lines.some((line) => line.includes("calls are paused"))).toBe(true);
  });

  it("stops with a clear message after 30 minutes of an outage, having made few calls, and loses nothing for the next run", async () => {
    const clock = fakeClock();
    const down = fakeHive({}, {}, () => new Response("<html>bad gateway</html>", { status: 503 }));
    const report = await runNotesJob({ ...deps(down.fetch), ...clock }, { personIds: people, rewrite: false, requestsPerSecond: 1000 });

    expect(report.stopped?.message).toContain("Hive has not answered through 30 minutes of waiting (last: HTTP 503)");
    expect(report.failed).toEqual([]);
    expect(down.calls.length).toBeLessThanOrEqual(people.length + 40);

    const back = fakeHive();
    const rerun = await run(back.fetch);
    expect(rerun.written.sort((a, b) => a - b)).toEqual(people);
    expect(back.writes()).toHaveLength(people.length);
  });

  it("keeps a paid write when its readings get no answer, and reads it again", async () => {
    const hive = fakeHive({}, { 5: [new Response("down", { status: 503 }), new Error("socket hang up"), new Response("down", { status: 500 })] });
    const report = await run(hive.fetch);

    expect(report.failed).toEqual([]);
    expect(hive.writes(5)).toHaveLength(1);
    expect(hive.reads(5)).toHaveLength(4);
  });

  it("times out a call left hanging while the laptop slept, and treats it like any outage", async () => {
    const clock = fakeClock();
    let slept = false;
    const hive = fakeHive({}, {}, (call, init) => {
      if (slept || call.personId !== 5) return null;
      slept = true;
      clock.advance(3 * 3600_000);
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    });
    const report = await runNotesJob({ ...deps(hive.fetch), ...clock }, { personIds: people, rewrite: false, requestsPerSecond: 1000 });

    expect(report.stopped).toBeNull();
    expect(report.failed).toEqual([]);
    expect(hive.writes(5)).toHaveLength(2);
  });

  it("keeps the first cause when it stops, and starts no new call after it", async () => {
    let creditGone = () => {};
    const gone = new Promise<void>((resolve) => (creditGone = resolve));
    const hive = fakeHive({}, {}, (call) => {
      if (call.personId === 5) {
        setTimeout(creditGone, 20);
        return new Response("no credit", { status: 405 });
      }
      if (call.personId === 3) return gone.then(() => new Response("bad key", { status: 401 }));
      return null;
    });
    const report = await runNotesJob(deps(hive.fetch), { personIds: [3, 5, 8], rewrite: false, requestsPerSecond: 1000, concurrency: 2 });

    expect(report.stopped?.message).toContain("out of credit");
    expect(hive.calls.map((call) => call.personId).sort()).toEqual([3, 5]);
  });

  it("makes no reading call for notes whose reply arrives after the job stopped", async () => {
    let creditGone = () => {};
    const gone = new Promise<void>((resolve) => (creditGone = resolve));
    const hive = fakeHive({}, {}, (call) => {
      if (call.personId === 5) {
        setTimeout(creditGone, 20);
        return new Response("no credit", { status: 405 });
      }
      if (call.personId === 3) return gone.then(() => hiveReply(JSON.stringify(goodNotes(3))));
      return null;
    });
    const report = await runNotesJob(deps(hive.fetch), { personIds: [3, 5], rewrite: false, requestsPerSecond: 1000, concurrency: 2 });

    expect(report.stopped?.message).toContain("out of credit");
    expect(hive.reads()).toHaveLength(0);
  });

  it("reports everyone it gave up on even when the job stops early", async () => {
    const hive = fakeHive({ 3: Array.from({ length: 10 }, () => hiveReply("")), 5: [new Response("no credit", { status: 405 })] });
    const report = await runNotesJob(deps(hive.fetch), { personIds: [3, 5, 8], rewrite: false, requestsPerSecond: 1000, concurrency: 1 });

    expect(report.stopped?.message).toContain("out of credit");
    expect(report.failed.map((failure) => failure.personId)).toEqual([3]);
  });

  it("reports progress with the pace, time left, spend, cost per person, projection and cached share, and no line per call", async () => {
    await run(fakeHive().fetch);

    const last = lines.at(-1) ?? "";
    expect(last).toMatch(/^\[notes\] \d{4}-\d\d-\d\d \d\d:\d\d:\d\d 3 of 3 people done, 0 failed, 0 left; /);
    expect(last).toMatch(/a minute, about 0 h 0 min left; spent \$0\.001440, \$0\.000480 a person written, projected \$0\.001440 in all; 0% of prompt tokens cached$/);
    expect(lines.some((line) => line.includes("job budget"))).toBe(false);
  });

  it("takes over a lock whose process id now belongs to another process", async () => {
    await writeFile(join(rawDir, ".lock"), JSON.stringify({ pid: process.pid, startedAt: "2020-01-01T00:00:00.000Z" }));
    await expect(run(fakeHive().fetch)).resolves.toMatchObject({ failed: [] });
  });

  it("names the lock file, and when it is safe to delete, when it refuses to start", async () => {
    await writeFile(join(rawDir, ".lock"), JSON.stringify({ pid: process.pid, startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString() }));
    await expect(run(fakeHive().fetch)).rejects.toThrow(`If no notes job is running, it is safe to delete the lock ${join(rawDir, ".lock")}`);
  });

  it("writes everyone, paying once each, when the database connection is cut part way", async () => {
    const cuttable = await openCuttableTestDatabase();
    await writeFirm(cuttable.db, firm, BRIEFS);
    let calls = 0;
    const hive = fakeHive({}, {}, () => {
      calls++;
      if (calls === 2) cuttable.cut("after", 3);
      if (calls === 4) cuttable.cut("before", 4);
      return null;
    });
    const report = await runNotesJob({ ...deps(hive.fetch), db: cuttable.db }, { personIds: people, rewrite: false, requestsPerSecond: 1000 });

    expect(report.stopped).toBeNull();
    expect(report.written.sort((a, b) => a - b)).toEqual(people);
    expect(hive.writes()).toHaveLength(people.length);
    const notes = await cuttable.db.selectFrom("visible.chunk").select("person_id").where("kind", "=", "note").execute();
    expect(notes).toHaveLength(people.reduce((sum, id) => sum + planFor(id).length, 0));
    expect(await spentUsd(cuttable.db, "deepseek")).toBeGreaterThanOrEqual(6 * 0.00024 - 1e-12);
    await cuttable.db.destroy();
  });

  it("survives a Hive server that drops out for a while and a database connection cut mid-run: everyone gets complete notes, paid for once", async () => {
    const clock = fakeClock();
    let downAt: number | null = null;
    const cuttable = await openCuttableTestDatabase();
    await writeFirm(cuttable.db, firm, BRIEFS);
    const everyone = firm.people.map((person) => person.id);
    let requests = 0;
    const answered: Call[] = [];
    // A real HTTP server in Hive's place: after a few calls it drops every connection for five
    // minutes, then answers 503 for five more, then comes back. The database is cut twice.
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        requests++;
        if (requests === 3) cuttable.cut("after", 2);
        if (requests === 12) cuttable.cut("before", 3);
        if (requests === 6) downAt = clock.now();
        const down = downAt === null ? null : clock.now() - downAt;
        if (down !== null && down < 5 * 60_000) {
          request.socket.destroy();
          return;
        }
        if (down !== null && down < 10 * 60_000) {
          response.writeHead(503).end("<html>unavailable</html>");
          return;
        }
        const call = callOf({ body });
        answered.push(call);
        void hiveReply(call.role === "write" ? JSON.stringify(goodNotes(call.personId)) : readings(call.personId))
          .text()
          .then((text) => response.writeHead(200, { "content-type": "application/json" }).end(text));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("the fake Hive server has no port");
    const fetch: typeof globalThis.fetch = (_url, init) => globalThis.fetch(`http://127.0.0.1:${address.port}/api/v3/chat/completions`, init);

    try {
      const report = await runNotesJob({ ...deps(fetch), ...clock, db: cuttable.db }, { personIds: everyone, rewrite: false, requestsPerSecond: 1000, concurrency: 4 });

      expect(report.stopped).toBeNull();
      expect(report.failed).toEqual([]);
      expect(lines.some((line) => line.includes("(fetch failed)"))).toBe(true);
      expect(lines.some((line) => line.includes("(HTTP 503)"))).toBe(true);
      expect(lines.some((line) => line.includes("answering again"))).toBe(true);
      expect(report.written.sort((a, b) => a - b)).toEqual(everyone);
      for (const id of everyone) expect(answered.filter((call) => call.personId === id && call.role === "write"), `person ${id}`).toHaveLength(1);
      // Whether storing in person order had to move anything depends on the order people finished
      // in and on which query a cut landed on, so the end state is checked instead.
      const inIdOrder = await cuttable.db.selectFrom("visible.chunk").select(["person_id", "note_seq"]).where("kind", "=", "note").orderBy("id").execute();
      expect(inIdOrder).toEqual(everyone.flatMap((id) => planFor(id).map((note) => ({ person_id: id, note_seq: note.seq }))));
      // Each answered call is settled at its cost; a call with no answer stays at its maximum.
      const ledger = await cuttable.db.selectFrom("spend").select(["cost_usd", "reserved_usd"]).execute();
      expect(ledger.filter((row) => row.cost_usd !== null && row.cost_usd < row.reserved_usd)).toHaveLength(answered.length);
      expect(await spentUsd(cuttable.db, "deepseek")).toBeGreaterThan(answered.length * 0.00024);

      const again = fakeHive();
      await runNotesJob({ ...deps(again.fetch), db: cuttable.db }, { personIds: everyone, rewrite: false, requestsPerSecond: 1000 });
      expect(again.calls).toHaveLength(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await cuttable.db.destroy();
    }
  });
});

const firm40 = generateFirm({ seed: 1, size: 40, briefs: BRIEFS });
const textsFor = (personId: number) =>
  (firm40.notePlans[personId - 1] ?? []).map((note) => ({ seq: note.seq, text: `Note ${note.seq} about person ${personId}.` }));

async function noteBodies(db: Kysely<Database>) {
  return db.selectFrom("visible.chunk").select(["person_id", "note_seq", "body"]).where("kind", "=", "note").orderBy("person_id").orderBy("note_seq").execute();
}

describe("saved notes", () => {
  let db: Kysely<Database>;
  beforeEach(async () => {
    db = await openTestDatabase();
    await writeFirm(db, firm40, BRIEFS);
  });
  afterEach(async () => {
    await db.destroy();
  });

  it("are stored once each, as a chunk that starts with the person, current title, kind and date", async () => {
    await saveNotes(db, firm40, 5, textsFor(5));

    const plan = firm40.notePlans[4] ?? [];
    const person = firm40.visible.people[4];
    const title = person?.workHistory.at(-1)?.title;
    const kindLabel = (kind: "note" | "call") => (kind === "call" ? "call summary" : "note");
    expect(await noteBodies(db)).toEqual(
      plan.map((note) => ({
        person_id: 5,
        note_seq: note.seq,
        body: `${person?.name} · ${title} · ${kindLabel(note.kind)} · ${note.writtenOn}\nNote ${note.seq} about person 5.`,
      })),
    );
  });

  it("replace the person's earlier notes, and nobody else's", async () => {
    await saveNotes(db, firm40, 5, textsFor(5));
    await saveNotes(db, firm40, 6, textsFor(6));
    await saveNotes(db, firm40, 5, textsFor(5).map((note) => ({ ...note, text: "Rewritten." })));

    const bodies = await noteBodies(db);
    expect(bodies.filter((row) => row.person_id === 5).every((row) => row.body.endsWith("\nRewritten."))).toBe(true);
    expect(bodies.filter((row) => row.person_id === 6)).toHaveLength(textsFor(6).length);
  });

  it("survive writing the same firm40 again, as pnpm generate does", async () => {
    await saveNotes(db, firm40, 5, textsFor(5));
    const before = await noteBodies(db);

    await writeFirm(db, firm40, BRIEFS);

    expect(await noteBodies(db)).toEqual(before);
    const { rows } = await sql<{ count: number }>`select count(*)::int as count from visible.chunk where kind = 'profile'`.execute(db);
    expect(rows[0]?.count).toBe(40);
  });

  it("stop a firm40 being written that would make them wrong: another seed, too few people or a changed note plan", async () => {
    await saveNotes(db, firm40, 30, textsFor(30));
    const before = await noteBodies(db);

    await expect(writeFirm(db, generateFirm({ seed: 2, size: 40, briefs: BRIEFS }), BRIEFS)).rejects.toThrow("paid notes");
    await expect(writeFirm(db, generateFirm({ seed: 1, size: 20, briefs: BRIEFS }), BRIEFS)).rejects.toThrow("paid notes");
    const changed = { ...firm40, notePlans: firm40.notePlans.map((plan, i) => (i === 29 ? plan.map((note) => ({ ...note, recruiter: (note.recruiter + 1) % 6 })) : plan)) };
    await expect(writeFirm(db, changed, BRIEFS)).rejects.toThrow("paid notes");

    expect(await noteBodies(db)).toEqual(before);
  });
});

describe("the notes sample", () => {
  const full = generateFirm({ seed: 1, size: FULL_SIZE, briefs: BRIEFS });
  const sample = notesSample(full, BRIEFS);

  it("is 200 different people", () => {
    expect(new Set(sample).size).toBe(200);
  });

  it("starts with D1's six lowest-id matches and four lowest-id near-misses, each breaking a different condition", () => {
    expect(sample.slice(0, 10)).toEqual([58, 1646, 1733, 3473, 3867, 4015, 951, 953, 2033, 8033]);
    const broken = sample.slice(6, 10).map((id) => full.plants.find((plant) => plant.personId === id)?.broken);
    expect(broken).toEqual(["function", "level", "years", "industry"]);
  });

  it("gives every dev brief six people from its answer key, then fills up with the lowest unused ids", () => {
    for (const brief of BRIEFS.filter((entry) => entry.set === "dev")) {
      const key = new Set(answerKey(brief.rule, full));
      expect(sample.filter((id) => key.has(id)).length, brief.id).toBeGreaterThanOrEqual(6);
    }
    expect(sample.slice(100, 105)).toEqual([1, 2, 3, 4, 5]);
    expect(sample).not.toContain(104);
    expect(sample.at(-1)).toBe(103);
  });
});
