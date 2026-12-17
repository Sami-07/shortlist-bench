import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "./db";
import type { Criterion } from "./funnel-criteria";
import { JUDGE_HIVE_MAX_TOKENS, JUDGE_HIVE_THINKING, judgeHivePrompt, judgeWithHive, readHiveCheck } from "./judge-hive";
import { hiveRequest, openHive, type HiveCall } from "./notes-hive";
import { openTestDatabase } from "../test-helpers/test-database";
import type { VisibleRecord } from "./visible-record";

const criteria: Criterion[] = [
  { kind: "structured", field: "level", value: ["VP"], mustHave: true },
  { kind: "semantic", field: "relocation", value: ["Denver"], mustHave: true },
];
const record: VisibleRecord = {
  personId: 7,
  name: "Ines Vale",
  headline: "VP of Product at Garnet",
  parts: [
    { id: "profile", evidence: { kind: "profile" }, heading: "the CRM's profile", text: "VP of Product at Garnet, 2019 to present" },
    { id: "note 1", evidence: { kind: "note", date: "2025-03-02" }, heading: "a recruiter's note written on 2025-03-02", text: "Ines would happily move to Denver for the right role." },
  ],
};

// The shape of a Hive chat completion, as saved from live calls.
const answeredCall = (content: string, finishReason: string): HiveCall => ({
  startedAt: "2026-12-17T10:00:00.000Z",
  reply: {
    status: 200,
    costUsd: 0.0003,
    latencyMs: 4200,
    body: JSON.stringify({
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finishReason }],
      usage: { prompt_tokens: 900, completion_tokens: 1100, completion_tokens_details: { reasoning_tokens: 950 } },
    }),
  },
});

describe("DeepSeek on Hive as a judge", () => {
  it("asks with the criteria check's instructions and criteria, thinking at high effort, for a json reply", () => {
    const prompt = judgeHivePrompt("VPs who would move to Denver", criteria, record);
    const { body } = hiveRequest(prompt, JUDGE_HIVE_MAX_TOKENS, undefined, JUDGE_HIVE_THINKING);
    const sent: unknown = JSON.parse(body);

    expect(sent).toMatchObject({ reasoning_effort: "high", response_format: { type: "json_object" } });
    expect(body).toContain("Judge as a careful recruiter would");
    expect(body).toContain("1. level: VP (must-have)");
    expect(body).toContain("2. would move to: Denver (must-have)");
    expect(body).toContain("happily move to Denver");
  });

  it("reads a reply the way the criteria check does: a pass needs its quote in the record", () => {
    const reply = JSON.stringify({
      checks: [
        { criterion: 1, source: "profile", quote: "VP of Product at Garnet", pass: true },
        { criterion: 2, source: "note 1", quote: "Ines is moving to Denver", pass: true },
      ],
    });
    const check = readHiveCheck(answeredCall(reply, "stop"), criteria, record);

    expect(check.outcome).toBe("checked");
    expect(check.results.map((result) => [result.pass, result.unproven])).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it("reports a reply cut off at its limit, a refused one and one that is not json, judging nothing", () => {
    expect(readHiveCheck(answeredCall("{\"checks\": [", "length"), criteria, record)).toMatchObject({ outcome: "cut_off", results: [] });
    expect(readHiveCheck(answeredCall("", "content_filter"), criteria, record)).toMatchObject({ outcome: "refused", results: [] });
    expect(readHiveCheck(answeredCall("I think so.", "stop"), criteria, record)).toMatchObject({ outcome: "failed", results: [] });
  });
});

describe("judging people with DeepSeek on Hive", () => {
  let ledger: Kysely<Database>;
  let folder: string;
  beforeEach(async () => {
    ledger = await openTestDatabase();
    folder = await mkdtemp(join(tmpdir(), "judge-hive-"));
  });
  afterEach(async () => {
    await ledger.destroy();
    await rm(folder, { recursive: true });
  });
  const job = { name: "judge-test", budgetUsd: 1, log: () => {} };
  const testHive = (fetch: typeof globalThis.fetch) =>
    openHive({ db: ledger, job, fetch, apiKey: "test", requestsPerSecond: 1000, sleep: async () => {}, now: Date.now, log: () => {} });
  const item = (personId: number, name: string) => ({ id: `J01-${personId}`, query: "VPs who would move to Denver", criteria, record: { ...record, personId, name } });
  const passes = JSON.stringify({
    checks: [
      { criterion: 1, source: "profile", quote: "VP of Product at Garnet", pass: true },
      { criterion: 2, source: "note 1", quote: "happily move to Denver", pass: true },
    ],
  });
  const answer = () => new Response(answeredCall(passes, "stop").reply?.body, { status: 200 });

  it("reads an error answer whose body is not json as a failed check, and reads it again on a rerun without paying", async () => {
    let posts = 0;
    const fetch: typeof globalThis.fetch = async () => {
      posts++;
      return new Response("Bad Request", { status: 400 });
    };

    const first = await judgeWithHive(testHive(fetch), folder, [item(7, "Ines Vale")], 1);
    const again = await judgeWithHive(testHive(fetch), folder, [item(7, "Ines Vale")], 1);

    expect(first.checks.get("J01-7")).toMatchObject({ outcome: "failed", problem: "HTTP 400" });
    expect(again.checks.get("J01-7")).toMatchObject({ outcome: "failed", problem: "HTTP 400" });
    expect(posts).toBe(1);
  });

  it("after one person's error starts no new call, and throws only once the call in flight is answered and settled", async () => {
    // Slow's call is held until released; Quick's answers once Slow's is in flight; Broken's saved
    // calls are not json, so reading them fails; Never comes after and must not be called.
    let slowSent = () => {};
    const slowInFlight = new Promise<void>((resolve) => (slowSent = resolve));
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const posted: string[] = [];
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      const name = ["Slow", "Quick", "Broken", "Never"].find((known) => String(init?.body).includes(known)) ?? "unknown";
      posted.push(name);
      if (name === "Slow") {
        slowSent();
        await released;
      } else await slowInFlight;
      return answer();
    };
    await writeFile(join(folder, "J01-3.json"), "not json");
    const hive = testHive(fetch);
    let ended = false;

    const run = judgeWithHive(hive, folder, [item(1, "Slow"), item(2, "Quick"), item(3, "Broken"), item(4, "Never")], 2).finally(() => (ended = true));
    await vi.waitFor(() => expect(hive.stopped).not.toBeNull());
    expect(ended).toBe(false);
    release();

    await expect(run).rejects.toThrow(SyntaxError);
    expect(posted.sort()).toEqual(["Quick", "Slow"]);
    const spend = await ledger.selectFrom("spend").select(["settled_at"]).where("job", "=", "judge-test").execute();
    expect(spend).toEqual([{ settled_at: expect.any(Date) }, { settled_at: expect.any(Date) }]);
    const slowCalls = JSON.parse(await readFile(join(folder, "J01-1.json"), "utf8")) as HiveCall[];
    expect(slowCalls[0]?.reply?.status).toBe(200);
  });
});
