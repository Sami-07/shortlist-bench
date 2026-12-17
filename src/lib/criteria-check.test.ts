import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHECK_SETTINGS, CheckSettings, checkRequest, liveChecker, maxCheckCostUsd, readCheckReply, type MessageReply } from "./criteria-check";
import type { Database } from "./db";
import type { Criterion } from "./funnel-criteria";
import { BudgetExceededError } from "./spend";
import { openTestDatabase } from "../test-helpers/test-database";
import type { VisibleRecord } from "./visible-record";

const criteria: Criterion[] = [
  { kind: "structured", field: "level", value: ["VP"], mustHave: true },
  { kind: "structured", field: "industry", value: ["logistics"], mustHave: true },
  { kind: "semantic", field: "relocation", value: ["Singapore"], mustHave: false },
];
const record = (personId: number): VisibleRecord => ({
  personId,
  name: `Person ${personId}`,
  headline: "SVP Sales at Ferro Freight",
  parts: [
    { id: "profile", evidence: { kind: "profile" }, heading: "the CRM's profile", text: "Work history:\nSVP Sales, Ferro Freight (logistics), 2020 to present" },
    { id: "note 1", evidence: { kind: "note", date: "2025-03-02" }, heading: "a note", text: "Would “happily   move” to Singapore." },
  ],
});
type Check = { criterion: number; source: string; quote: string; pass: boolean };
const message = (checks: Check[], stopReason = "end_turn"): MessageReply => ({
  content: [
    { type: "thinking", text: undefined },
    { type: "text", text: JSON.stringify({ checks }) },
  ],
  stop_reason: stopReason,
  usage: { input_tokens: 900, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 1400 },
});

describe("reading the model's checks of one person", () => {
  it("keeps a pass only when its quote is in the record, allowing spacing and quotation-mark differences", () => {
    const check = readCheckReply(
      message([
        { criterion: 1, source: "profile", quote: "VP Sales, Ferro Freight", pass: true },
        { criterion: 2, source: "profile", quote: "Ferro Freight (logistics)", pass: true },
        { criterion: 3, source: "note 1", quote: 'Would "happily move" to Singapore.', pass: true },
      ]),
      criteria,
      record(7),
    );

    expect(check).toEqual({
      personId: 7,
      outcome: "checked",
      problem: null,
      results: [
        // "VP Sales" only appears inside "SVP Sales", so the quote is not in the record.
        { pass: false, quote: "VP Sales, Ferro Freight", source: null, partId: null, unproven: true },
        { pass: true, quote: "Ferro Freight (logistics)", source: { kind: "profile" }, partId: "profile", unproven: false },
        { pass: true, quote: 'Would "happily move" to Singapore.', source: { kind: "note", date: "2025-03-02" }, partId: "note 1", unproven: false },
      ],
    });
  });

  it("keeps a fail, and its quote only when the quote is in the record", () => {
    const check = readCheckReply(
      message([
        { criterion: 1, source: "profile", quote: "SVP Sales", pass: false },
        { criterion: 2, source: "", quote: "", pass: false },
        { criterion: 3, source: "note 1", quote: "a quote the record lacks", pass: false },
      ]),
      criteria,
      record(7),
    );

    expect(check.results).toEqual([
      { pass: false, quote: "SVP Sales", source: { kind: "profile" }, partId: "profile", unproven: false },
      { pass: false, quote: null, source: null, partId: null, unproven: false },
      { pass: false, quote: null, source: null, partId: null, unproven: false },
    ]);
  });

  it("passes nothing for a refusal, a reply cut off at its limit, or one that does not judge every criterion once", () => {
    const all = (pass: boolean): Check[] => [1, 2, 3].map((criterion) => ({ criterion, source: "profile", quote: "SVP Sales", pass }));
    const refusal: MessageReply = { ...message([]), content: [], stop_reason: "refusal", stop_details: { category: "cyber", explanation: null } };

    expect(readCheckReply(refusal, criteria, record(7))).toEqual({ personId: 7, outcome: "refused", problem: "refused (cyber)", results: [] });
    expect(readCheckReply(message(all(true), "max_tokens"), criteria, record(7))).toMatchObject({ outcome: "cut_off", results: [] });
    expect(readCheckReply(message(all(true).slice(0, 2)), criteria, record(7))).toMatchObject({ outcome: "failed", results: [] });
    expect(readCheckReply(message([...all(true), { criterion: 3, source: "", quote: "", pass: false }]), criteria, record(7))).toMatchObject({
      outcome: "failed",
      problem: "the reply judges criterion 3 2 times",
    });
    expect(readCheckReply({ ...message([]), content: [{ type: "text", text: "not json" }] }, criteria, record(7))).toMatchObject({ outcome: "failed" });
  });
});

describe("the check's settings", () => {
  it("refuses thinking between tools on any model but Sonnet", () => {
    expect(CheckSettings.safeParse({ ...CHECK_SETTINGS.sonnet, thinking: "between_tools" }).success).toBe(true);
    expect(CheckSettings.safeParse({ ...CHECK_SETTINGS.haiku, thinking: "between_tools" }).success).toBe(false);
  });
});

describe("the check's request", () => {
  it("caches the instructions and the search's criteria, and sends only the person's record after them", () => {
    const first = checkRequest(CHECK_SETTINGS.haiku, "VPs at logistics companies", criteria, record(1));
    const second = checkRequest(CHECK_SETTINGS.haiku, "VPs at logistics companies", criteria, record(2));

    expect(first.system).toEqual(second.system);
    expect(first.output_config).toEqual(second.output_config);
    expect(first.system.map((block) => block.cache_control)).toEqual([{ type: "ephemeral" }, { type: "ephemeral" }]);
    expect(first.system[1]?.text).toContain('1. level: VP (must-have)\n2. industry: logistics (must-have)\n3. would move to: Singapore (preferred)');
    expect(first.messages).toEqual([{ role: "user", content: expect.stringContaining("[note 1] a note\nWould “happily   move” to Singapore.") }]);
    expect(first).not.toHaveProperty("temperature");
  });
});

describe("the live checker", () => {
  let ledger: Kysely<Database>;
  beforeEach(async () => {
    ledger = await openTestDatabase();
  });
  afterEach(async () => {
    await ledger.destroy();
  });

  const allPass = JSON.stringify({ checks: [1, 2, 3].map((criterion) => ({ criterion, source: "profile", quote: "Ferro Freight (logistics)", pass: true })) });
  const ok = () =>
    new Response(
      JSON.stringify({
        content: [{ type: "text", text: allPass }],
        stop_reason: "end_turn",
        usage: { input_tokens: 900, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 1400 },
      }),
      { status: 200 },
    );

  it("checks people several at a time, reports a person whose request got no answer, and pays for the stage in the ledger", async () => {
    let inFlight = 0;
    let most = 0;
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      if (String(init?.body).includes("Person 3")) throw new TypeError("fetch failed");
      return ok();
    };
    const job = { name: "check-test", budgetUsd: 1, log: () => {} };
    const checker = liveChecker({ fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku });

    const run = await checker.check("VPs at logistics companies", criteria, [1, 2, 3, 4, 5].map(record));

    expect(run.checks.map((check) => [check.personId, check.outcome])).toEqual([
      [1, "checked"],
      [2, "checked"],
      [3, "failed"],
      [4, "checked"],
      [5, "checked"],
    ]);
    expect(run.checks[2]?.problem).toBe("no answer: The request got no answer (fetch failed)");
    expect(most).toBe(5);
    expect(run.calls).toHaveLength(4);
    expect(run.calls[0]).toMatchObject({ inputTokens: 2300, outputTokens: 300, cacheReadTokens: 1400, cacheWriteTokens: 0 });
    expect(run.calls[0]?.costUsd).toBeCloseTo((900 * 0.1 + 1400 * 0.01 + 300 * 0.5) / 1e6, 12);
    // The lost request counts at its most, since whether it was billed cannot be told.
    const lost = maxCheckCostUsd(CHECK_SETTINGS.haiku, checkRequest(CHECK_SETTINGS.haiku, "VPs at logistics companies", criteria, record(3)), "standard");
    const spend = await ledger.selectFrom("spend").select("cost_usd").where("job", "=", "check-test").execute();
    expect(spend).toEqual([{ cost_usd: expect.closeTo(run.calls.reduce((sum, call) => sum + call.costUsd, 0) + lost, 12) }]);
  });

  it("hands each person's check to onCheck as soon as it is read, before slower people are answered", async () => {
    const events: string[] = [];
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      if (String(init?.body).includes("Person 2")) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        events.push("answer 2");
      }
      return ok();
    };
    const job = { name: "check-test", budgetUsd: 1, log: () => {} };
    const checker = liveChecker({ fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku });

    await checker.check("VPs at logistics companies", criteria, [1, 2].map(record), (check) => events.push(`check ${check.personId}`));

    expect(events).toEqual(["check 1", "answer 2", "check 2"]);
  });

  it("times every call and the stage on the clock it is given", async () => {
    let now = 0;
    const fetch: typeof globalThis.fetch = async () => {
      now += 1000;
      return ok();
    };
    const job = { name: "check-test", budgetUsd: 1, log: () => {} };
    const checker = liveChecker({ fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku, clock: () => now });

    const run = await checker.check("VPs at logistics companies", criteria, [record(1)]);

    expect(run.calls.map((call) => [call.latencyMs, call.excludedMs])).toEqual([[1000, 0]]);
    expect(run.latencyMs).toBe(1000);
  });

  it("runs 20 checks at a time, or as many as it is told", async () => {
    let inFlight = 0;
    let most = 0;
    const fetch: typeof globalThis.fetch = async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return ok();
    };
    const job = { name: "check-test", budgetUsd: 1, log: () => {} };
    const people = Array.from({ length: 30 }, (_, i) => record(i + 1));

    await liveChecker({ fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku }).check("VPs at logistics companies", criteria, people);
    expect(most).toBe(20);
    most = 0;
    await liveChecker({ fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku, concurrency: 25 }).check("VPs at logistics companies", criteria, people);
    expect(most).toBe(25);
  });

  it("waits out a 429 for too many requests in flight, which comes with no retry-after, and leaves the wait out of the call's latency", async () => {
    let now = 0;
    const waits: number[] = [];
    let attempts = 0;
    const fetch: typeof globalThis.fetch = async () => {
      now += 300;
      if (++attempts > 2) return ok();
      // As the API answered on 2026-12-17.
      const message = "Number of concurrent requests across all models has exceeded your organization's limit. Wait for in-flight requests to complete and retry.";
      return new Response(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message } }), { status: 429 });
    };
    const sleep = async (ms: number) => {
      waits.push(ms);
      now += ms;
    };
    const job = { name: "check-test", budgetUsd: 1, log: () => {} };
    const checker = liveChecker({ fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku, clock: () => now, sleep });

    const run = await checker.check("VPs at logistics companies", criteria, [record(1)]);

    expect(run.checks.map((check) => check.outcome)).toEqual(["checked"]);
    expect(waits).toEqual([1000, 2000]);
    expect(run.calls.map((call) => [call.latencyMs, call.excludedMs])).toEqual([[300, 3600]]);
  });

  it("stops the search on an error answer or a bug, which would come again for everyone, rather than reporting one person as failed", async () => {
    const job = { name: "check-test", budgetUsd: 1, log: () => {} };
    const answering = (person3: () => Response): typeof globalThis.fetch => async (_input, init) => (String(init?.body).includes("Person 3") ? person3() : ok());
    const badRequest = liveChecker({ fetch: answering(() => new Response("bad request", { status: 400 })), apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku });
    const bug = liveChecker({
      fetch: answering(() => {
        throw new Error("a bug");
      }),
      apiKey: "k",
      ledger,
      job,
      settings: CHECK_SETTINGS.haiku,
    });

    await expect(badRequest.check("VPs at logistics companies", criteria, [1, 2, 3].map(record))).rejects.toThrow("The Anthropic API answered HTTP 400: bad request");
    await expect(bug.check("VPs at logistics companies", criteria, [1, 2, 3].map(record))).rejects.toThrow("a bug");
  });

  it("starts no new check once its job's signal fires, settles the stage at what was paid, and throws the signal's reason", async () => {
    const left = new AbortController();
    let sent = 0;
    const fetch: typeof globalThis.fetch = async () => {
      sent++;
      await new Promise((resolve) => setTimeout(resolve, 5));
      left.abort(new Error("The visitor left"));
      return ok();
    };
    const job = { name: "check-test", budgetUsd: 1, log: () => {}, signal: left.signal };
    const checker = liveChecker({ fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku });
    const people = Array.from({ length: 30 }, (_, i) => record(i + 1));

    await expect(checker.check("VPs at logistics companies", criteria, people)).rejects.toThrow("The visitor left");

    // Only the calls already in flight when the signal fired were made.
    expect(sent).toBeLessThan(people.length);
    const spend = await ledger.selectFrom("spend").select("cost_usd").where("job", "=", "check-test").execute();
    expect(spend).toEqual([{ cost_usd: expect.closeTo((sent * (900 * 0.1 + 1400 * 0.01 + 300 * 0.5)) / 1e6, 12) }]);
  });

  it("reserves each page before its first call and settles it before the next, stops after the page its caller calls done, and adds up the pages' time", async () => {
    let now = 0;
    const sent: string[] = [];
    const openWhenSent: number[] = [];
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      sent.push(String(init?.body).match(/Person \d+/)?.[0] ?? "");
      const open = await ledger.selectFrom("spend").select("id").where("job", "=", "check-test").where("settled_at", "is", null).execute();
      openWhenSent.push(open.length);
      now += 1000;
      return ok();
    };
    const job = { name: "check-test", budgetUsd: 1, log: () => {} };
    const checker = liveChecker({ fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku, clock: () => now });
    const seen: number[] = [];

    const run = await checker.check("VPs at logistics companies", criteria, [1, 2, 3, 4, 5].map(record), undefined, {
      size: 2,
      done: (checks) => {
        seen.push(checks.length);
        return checks.length >= 4;
      },
    });

    expect(seen).toEqual([2, 4]);
    expect(run.checks.map((check) => check.personId)).toEqual([1, 2, 3, 4]);
    expect(sent.toSorted()).toEqual(["Person 1", "Person 2", "Person 3", "Person 4"]);
    // Every call was made under its page's reservation, the only one open.
    expect(openWhenSent).toEqual([1, 1, 1, 1]);
    // The clock moves 1 s a call, so a page of two takes 2 s.
    expect(run.latencyMs).toBe(4000);
    const most = (personId: number) => maxCheckCostUsd(CHECK_SETTINGS.haiku, checkRequest(CHECK_SETTINGS.haiku, "VPs at logistics companies", criteria, record(personId)), "standard");
    const paid = (personIds: number[]) => run.calls.filter((call) => personIds.includes(call.personId ?? 0)).reduce((sum, call) => sum + call.costUsd, 0);
    const spend = await ledger.selectFrom("spend").select(["reserved_usd", "cost_usd"]).where("job", "=", "check-test").orderBy("id").execute();
    expect(spend).toEqual([
      { reserved_usd: expect.closeTo(most(1) + most(2), 12), cost_usd: expect.closeTo(paid([1, 2]), 12) },
      { reserved_usd: expect.closeTo(most(3) + most(4), 12), cost_usd: expect.closeTo(paid([3, 4]), 12) },
    ]);
  });

  it("reviews on while each page fits the budget, though every check it could reach at its most would not", async () => {
    const most = maxCheckCostUsd(CHECK_SETTINGS.haiku, checkRequest(CHECK_SETTINGS.haiku, "VPs at logistics companies", criteria, record(1)), "standard");
    const job = { name: "check-test", budgetUsd: most * 1.5, log: () => {} };
    const checker = liveChecker({ fetch: async () => ok(), apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku });

    const run = await checker.check("VPs at logistics companies", criteria, [1, 2, 3].map(record), undefined, { size: 1, done: () => false });

    expect(run.checks.map((check) => check.outcome)).toEqual(["checked", "checked", "checked"]);
  });

  it("stops before a page the budget cannot cover, paying for none of it and keeping the pages paid before", async () => {
    const most = maxCheckCostUsd(CHECK_SETTINGS.haiku, checkRequest(CHECK_SETTINGS.haiku, "VPs at logistics companies", criteria, record(1)), "standard");
    const callUsd = (900 * 0.1 + 1400 * 0.01 + 300 * 0.5) / 1e6;
    let sent = 0;
    const fetch: typeof globalThis.fetch = async () => {
      sent++;
      return ok();
    };
    const checker = (budgetUsd: number) => liveChecker({ fetch, apiKey: "k", ledger, job: { name: "check-test", budgetUsd, log: () => {} }, settings: CHECK_SETTINGS.haiku });

    // One page of two does not fit at all.
    await expect(checker(most * 1.5).check("VPs at logistics companies", criteria, [1, 2].map(record))).rejects.toThrow(BudgetExceededError);
    expect(sent).toBe(0);
    // In pages of one, the first fits; the second does not once the first is paid.
    await expect(checker(most + callUsd / 2).check("VPs at logistics companies", criteria, [1, 2].map(record), undefined, { size: 1, done: () => false })).rejects.toThrow(
      BudgetExceededError,
    );
    expect(sent).toBe(1);
    const spend = await ledger.selectFrom("spend").select("cost_usd").where("job", "=", "check-test").execute();
    expect(spend).toEqual([{ cost_usd: expect.closeTo(callUsd, 12) }]);
  });
});
