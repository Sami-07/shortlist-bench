import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckPages } from "./criteria-check";
import type { Database } from "./db";
import { passesMustHaves } from "./full-funnel";
import type { Criterion } from "./funnel-criteria";
import { hiveChecker, JUDGE_HIVE_MAX_TOKENS, JUDGE_HIVE_THINKING, judgeHivePrompt, judgeWithHive, readHiveCheck } from "./judge-hive";
import { hiveRequest, NOTES_MODEL, openHive, type HiveCall } from "./notes-hive";
import { deepseekCostUsd } from "./prices";
import { BudgetExceededError } from "./spend";
import { openTestDatabase } from "../test-helpers/test-database";
import { hiveAnswer } from "../test-helpers/test-hive";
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

describe("the DeepSeek full funnel's criteria checker", () => {
  let ledger: Kysely<Database>;
  beforeEach(async () => {
    ledger = await openTestDatabase();
  });
  afterEach(async () => {
    await ledger.destroy();
  });
  const query = "VPs who would move to Denver";
  const job = { name: "criteria-check-deepseek", budgetUsd: 1, log: () => {}, quiet: true };
  // One clock for Hive and the checker, which moves only when a reply takes time or the job waits.
  let clock = 0;
  const checker = (fetch: typeof globalThis.fetch) => {
    clock = 0;
    const sleep = async (ms: number) => {
      clock += ms;
    };
    const hive = openHive({ db: ledger, job, fetch, apiKey: "test", requestsPerSecond: 1000, sleep, now: () => clock, log: () => {} });
    return hiveChecker(hive, () => clock);
  };
  // Answers after a reply time of 4.2 seconds.
  const answering = (reply: (body: string) => Response) => {
    const bodies: string[] = [];
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      bodies.push(String(init?.body));
      clock += 4200;
      return reply(String(init?.body));
    };
    return { fetch, bodies };
  };
  const reply = (...checks: { criterion: number; source: string; quote: string; pass: boolean }[]) => JSON.stringify({ checks });
  const ledgerRows = () => ledger.selectFrom("spend").select(["provider", "model", "reserved_usd", "cost_usd", "settled_at"]).where("job", "=", job.name).orderBy("id").execute();

  it("passes a person only on quotes in their record, thinking at high effort, and keeps the call's tokens, cost and time", async () => {
    const hive = answering(() =>
      hiveAnswer(
        reply(
          { criterion: 1, source: "profile", quote: "VP of Product at Garnet", pass: true },
          { criterion: 2, source: "note 1", quote: "happily move to Denver", pass: true },
        ),
      ),
    );

    const run = await checker(hive.fetch).check(query, criteria, [record]);

    expect(JSON.parse(hive.bodies[0] ?? "{}")).toMatchObject({
      model: NOTES_MODEL,
      reasoning_effort: "high",
      max_thinking_tokens: JUDGE_HIVE_THINKING.maxTokens,
      max_completion_tokens: JUDGE_HIVE_MAX_TOKENS,
    });
    expect(run.checks).toHaveLength(1);
    expect(passesMustHaves(criteria, run.checks[0] ?? { personId: 0, outcome: "failed", problem: null, results: [] })).toBe(true);
    const costUsd = deepseekCostUsd({ prompt_tokens: 3000, completion_tokens: 1200, prompt_tokens_details: { cached_tokens: 2500 } });
    expect(run.calls).toEqual([
      { provider: "deepseek", model: NOTES_MODEL, inputTokens: 3000, outputTokens: 1200, cacheReadTokens: 2500, costUsd, latencyMs: 4200, excludedMs: 0, personId: 7 },
    ]);
    expect(run.latencyMs).toBe(4200);
    expect(await ledgerRows()).toEqual([{ provider: "deepseek", model: NOTES_MODEL, reserved_usd: expect.any(Number), cost_usd: costUsd, settled_at: expect.any(Date) }]);
  });

  it("fails a person on a failed criterion, and on a pass whose quote is not in the record", async () => {
    const hive = answering((body) =>
      hiveAnswer(
        body.includes("Ines Vale")
          ? reply({ criterion: 1, source: "profile", quote: "VP of Product at Garnet", pass: true }, { criterion: 2, source: "", quote: "", pass: false })
          : reply({ criterion: 1, source: "profile", quote: "VP of Product at Garnet", pass: true }, { criterion: 2, source: "note 1", quote: "Lena is moving to Denver", pass: true }),
      ),
    );

    const run = await checker(hive.fetch).check(query, criteria, [record, { ...record, personId: 8, name: "Lena Ost" }]);

    expect(run.checks.map((check) => [check.personId, check.results.map((result) => [result.pass, result.unproven]), passesMustHaves(criteria, check)])).toEqual([
      [7, [[true, false], [false, false]], false],
      [8, [[true, false], [false, true]], false],
    ]);
  });

  it("reads a reply that is not json, or cut off at its limit, as a check that passes nothing, and goes on", async () => {
    const hive = answering((body) => hiveAnswer(body.includes("Ines Vale") ? "I think so." : '{"checks": [', body.includes("Ines Vale") ? "stop" : "length"));

    const run = await checker(hive.fetch).check(query, criteria, [record, { ...record, personId: 8, name: "Lena Ost" }]);

    expect(run.checks.map((check) => [check.personId, check.outcome, check.results, passesMustHaves(criteria, check)])).toEqual([
      [7, "failed", [], false],
      [8, "cut_off", [], false],
    ]);
    expect(run.calls).toHaveLength(2);
  });

  it("waits out a 429 and asks again, leaving the refused try and the wait out of the latency", async () => {
    let posts = 0;
    const hive = answering(() => {
      posts++;
      return posts === 1 ? new Response("Too Many Requests", { status: 429 }) : hiveAnswer(reply({ criterion: 1, source: "", quote: "", pass: false }, { criterion: 2, source: "", quote: "", pass: false }));
    });

    const run = await checker(hive.fetch).check(query, criteria, [record]);

    expect(posts).toBe(2);
    expect(run.checks[0]?.outcome).toBe("checked");
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]?.latencyMs).toBe(4200);
    expect(run.calls[0]?.excludedMs).toBeGreaterThan(4200);
    expect(run.latencyMs).toBe(4200);
    // Hive does not say whether it bills a 429, so the ledger keeps it at its most.
    const [refused, answered] = await ledgerRows();
    expect(refused?.cost_usd).toBe(refused?.reserved_usd);
    expect(answered?.cost_usd).toBeLessThan(answered?.reserved_usd ?? 0);
  });

  it("makes no call once it would take DeepSeek past its cap", async () => {
    await ledger.insertInto("spend").values({ provider: "deepseek", job: "notes", model: NOTES_MODEL, reserved_usd: 29.9999, cost_usd: 29.9999 }).execute();
    const hive = answering(() => hiveAnswer(reply()));

    await expect(checker(hive.fetch).check(query, criteria, [record])).rejects.toThrow(BudgetExceededError);
    expect(hive.bodies).toEqual([]);
  });

  it("stops on an error answer, which would come again for everyone, once the calls in flight are settled", async () => {
    const hive = answering(() => new Response("Bad Request", { status: 400 }));

    await expect(checker(hive.fetch).check(query, criteria, [record, { ...record, personId: 8, name: "Lena Ost" }])).rejects.toThrow("Hive answered HTTP 400: Bad Request");
    expect((await ledgerRows()).map((row) => row.settled_at)).toEqual([expect.any(Date), expect.any(Date)]);
  });

  it("reads page by page, the slowest of a page setting its time, and stops once the review is done", async () => {
    const hive = answering(() => hiveAnswer(reply({ criterion: 1, source: "", quote: "", pass: false }, { criterion: 2, source: "", quote: "", pass: false })));
    const people = [7, 8, 9, 10, 11].map((personId) => ({ ...record, personId }));
    const pages: CheckPages = { size: 2, done: (checks) => checks.length >= 4 };

    const run = await checker(hive.fetch).check(query, criteria, people, undefined, pages);

    expect(run.checks.map((check) => check.personId)).toEqual([7, 8, 9, 10]);
    expect(hive.bodies).toHaveLength(4);
    // Every reply takes 4.2 seconds, so each of the two pages read takes that long.
    expect(run.latencyMs).toBe(2 * 4200);
  });
});
