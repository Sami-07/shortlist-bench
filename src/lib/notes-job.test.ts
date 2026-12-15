import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import type { Database } from "./db";
import { generateFirm, writeFirm } from "./firm";
import { runNotesJob, type NotesJobDeps } from "./notes-job";
import { spentUsd } from "./spend";
import { openTestDatabase } from "./test-database";

const firm = generateFirm({ seed: 1, size: 12, briefs: BRIEFS });
const people = [3, 5, 8];

const words = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(" ");
const planFor = (personId: number) => firm.notePlans[personId - 1] ?? [];
const goodNotes = (personId: number): Record<string, string> =>
  Object.fromEntries(planFor(personId).map((note) => [`note_${note.seq}`, `${words(60)} p${personId}`]));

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
const personOf = (init: RequestInit | undefined): number => {
  const body = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
  const user = body.messages.find((message) => message.role === "user")?.content ?? "";
  const person = firm.visible.people.find((candidate) => user.includes(`Person: ${candidate.name} `));
  if (!person) throw new Error("request for an unknown person");
  return person.id;
};

// A fake Hive endpoint: each person's replies are served in order, then good notes.
function fakeHive(script: Record<number, Reply[]> = {}) {
  const calls: { personId: number; body: Record<string, unknown> }[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const personId = personOf(init);
    calls.push({ personId, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    const next = script[personId]?.shift();
    if (next instanceof Error) throw next;
    return next ?? hiveReply(JSON.stringify(goodNotes(personId)));
  };
  return { fetch, calls };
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

    expect(hive.calls.map((call) => call.personId).sort((a, b) => a - b)).toEqual(people);
    expect(hive.calls[0]?.body).toMatchObject({
      model: "deepseek-ai/deepseek-v4.1-flash-1214",
      reasoning_effort: "none",
      response_format: { type: "json_object" },
    });
    expect(report.written.sort((a, b) => a - b)).toEqual(people);
    const notes = await storedNotes();
    expect(notes).toHaveLength(people.reduce((sum, id) => sum + planFor(id).length, 0));
    expect(notes.every((note) => note.body.endsWith(`p${note.person_id}`))).toBe(true);
    // 1,000 input tokens at $0.10 and 400 output tokens at $0.35 per million, per person.
    expect(await spentUsd(db, "deepseek")).toBeCloseTo(3 * 0.00024, 10);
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
    expect(await spentUsd(db, "deepseek")).toBeCloseTo(3 * 0.00024, 10);
  });

  it("continues where it stopped: a person already done is skipped when more people are asked for", async () => {
    await run(fakeHive().fetch, { personIds: [3] });
    const hive = fakeHive();
    await run(hive.fetch);

    expect(hive.calls.map((call) => call.personId).sort((a, b) => a - b)).toEqual([5, 8]);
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

    expect(hive.calls.filter((call) => call.personId === 3)).toHaveLength(3);
    expect(hive.calls.filter((call) => call.personId === 5)).toHaveLength(2);
    expect(hive.calls.filter((call) => call.personId === 8)).toHaveLength(3);
    expect(report.failed).toEqual([]);
    expect((await storedNotes()).every((note) => note.body.endsWith(`p${note.person_id}`))).toBe(true);
  });

  it("gives up on a person after three bad replies, reports why, writes nothing for them and does not retry on a rerun", async () => {
    const hive = fakeHive({ 5: [hiveReply(""), hiveReply("[]"), hiveReply("{not json")] });
    const report = await run(hive.fetch);

    expect(report.failed).toEqual([{ personId: 5, problems: ["the reply is blank", "the reply is not notes json", "the reply is not valid json"] }]);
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
    expect(hive.calls.filter((call) => call.personId === 5)).toHaveLength(2);
    expect(await spentUsd(db, "deepseek")).toBeGreaterThan(3 * 0.00024 + 0.0001);
  });

  it("waits and retries when Hive says too many requests, without counting it as a bad reply", async () => {
    const tooMany = () => new Response("rate limited", { status: 429, headers: { "retry-after": "1" } });
    const hive = fakeHive({ 5: [tooMany(), tooMany(), tooMany()] });
    const report = await run(hive.fetch);

    expect(report.failed).toEqual([]);
    expect(hive.calls.filter((call) => call.personId === 5)).toHaveLength(4);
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
