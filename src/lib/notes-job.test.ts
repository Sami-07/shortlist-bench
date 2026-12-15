import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { BRIEFS } from "./briefs";
import type { Database } from "./db";
import { generateFirm, writeFirm } from "./firm";
import { notesInput, type NoteInput } from "./notes";
import { runNotesJob, type NotesJobDeps } from "./notes-job";
import type { NoteReading } from "./notes-reading";
import { spentUsd } from "./spend";
import { openTestDatabase } from "./test-database";

const firm = generateFirm({ seed: 1, size: 12, briefs: BRIEFS });
const people = [3, 5, 8];

const words = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(" ");
const planFor = (personId: number) => firm.notePlans[personId - 1] ?? [];
const inputFor = (personId: number) => notesInput(firm, personId);

// A note that shows the word scan every planned company, year, plain pay figure and city.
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
          return [`$${fact.fromK}k`];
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
const nothing: NoteReading = { jobs: [], relocation_cities: [], job_search: "not stated", pay_k: [], next_roles: [], company_details: [], past_searches: [], other: [] };
const DETAIL = { stage: "funding stage", ownership: "ownership", revenue: "revenue" } as const;
function faithfulReading(note: NoteInput): NoteReading {
  const reading = structuredClone(nothing);
  for (const fact of note.facts) {
    if (fact.kind === "seat") reading.jobs.push({ company: fact.company, function: fact.function, level: fact.level, start_year: fact.startYear, end_year: fact.endYear });
    if (fact.kind === "relocation") reading.relocation_cities.push(...fact.cities);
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
const hiveReply = (content: string, finishReason = "stop") =>
  new Response(
    JSON.stringify({
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finishReason }],
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 400,
        total_tokens: 1400,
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
function fakeHive(writes: Record<number, Reply[]> = {}, reads: Record<number, Reply[]> = {}) {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const call = callOf(init);
    calls.push(call);
    const next = (call.role === "write" ? writes : reads)[call.personId]?.shift();
    if (next instanceof Error) throw next;
    if (next) return next;
    return hiveReply(call.role === "write" ? JSON.stringify(goodNotes(call.personId)) : readings(call.personId));
  };
  const of = (role: Call["role"], personId?: number) => calls.filter((call) => call.role === role && (personId === undefined || call.personId === personId));
  return { fetch, calls, writes: (personId?: number) => of("write", personId), reads: (personId?: number) => of("read", personId) };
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
    const lostFirst = (reading: NoteReading): NoteReading => ({ ...reading, jobs: [], past_searches: [], company_details: [], job_search: "not stated", pay_k: [], next_roles: [], relocation_cities: [] });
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

  it("gives up after four tries that read back wrong, says what was wrong, saves nothing for them and pays no more on a rerun", async () => {
    const wrong = () => hiveReply(readings(5, addsAFact));
    const hive = fakeHive({}, { 5: [wrong(), wrong(), wrong(), wrong()] });
    const report = await run(hive.fetch);

    expect(hive.writes(5)).toHaveLength(4);
    expect(report.failed.map((failure) => failure.personId)).toEqual([5]);
    expect(report.failed[0]?.problems).toHaveLength(4);
    expect(report.failed[0]?.problems[0]).toContain("added next role: SVP Sales");
    expect((await storedNotes()).some((note) => note.person_id === 5)).toBe(false);

    const again = fakeHive();
    await run(again.fetch);
    expect(again.calls).toHaveLength(0);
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
    await expect(run(hive.fetch)).rejects.toThrow("out of credit");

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
    expect(hive.writes(8)).toHaveLength(3);
    expect(report.failed).toEqual([]);
    expect((await storedNotes()).every((note) => note.body.endsWith(`p${note.person_id}`))).toBe(true);
  });

  it("gives up on a person after four bad replies, reports why, writes nothing for them and does not retry on a rerun", async () => {
    const hive = fakeHive({ 5: [hiveReply(""), hiveReply("[]"), hiveReply("{not json"), hiveReply("")] });
    const report = await run(hive.fetch);

    expect(report.failed).toEqual([{ personId: 5, problems: ["the reply is blank", "the reply is not notes json", "the reply is not valid json", "the reply is blank"] }]);
    expect((await storedNotes()).some((note) => note.person_id === 5)).toBe(false);

    const again = fakeHive();
    const rerun = await run(again.fetch);
    expect(again.calls).toHaveLength(0);
    expect(rerun.failed.map((failure) => failure.personId)).toEqual([5]);
  });

  it("counts a call whose reply never arrived as possibly billed, keeps it at its reserved maximum and retries it", async () => {
    const hive = fakeHive({ 5: [new Error("socket hang up")] });
    const report = await run(hive.fetch);

    expect(report.lostReplies).toBe(1);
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
    await expect(runNotesJob(deps(hive.fetch), { personIds: people, rewrite: false, requestsPerSecond: 1000, concurrency: 1 })).rejects.toThrow(
      "out of credit",
    );
    expect(hive.calls).toHaveLength(1);
  });

  it("rewrites people on purpose only when their notes came from an older prompt", async () => {
    await run(fakeHive().fetch);
    const hive = fakeHive();
    const report = await run(hive.fetch, { rewrite: true });

    expect(hive.calls).toHaveLength(0);
    expect(report.written).toEqual([]);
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

    await expect(run(fakeHive().fetch)).rejects.toThrow("another notes job");
    release();
    await first;
    await expect(run(fakeHive().fetch)).resolves.toMatchObject({ failed: [] });
  });
});
