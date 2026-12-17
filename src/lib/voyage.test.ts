import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Database } from "./db";
import { openTestDatabase } from "../test-helpers/test-database";
import { fakeVoyage } from "../test-helpers/test-voyage";
import { voyageClient } from "./voyage";

describe("the Voyage client", () => {
  let ledger: Kysely<Database>;
  beforeEach(async () => {
    ledger = await openTestDatabase();
  });
  afterEach(async () => {
    await ledger.destroy();
  });

  const job = { name: "test", budgetUsd: 1, log: () => {} };
  const freeTier = () => {
    let clock = 0;
    const sleeps: number[] = [];
    return { tier: "free" as const, now: () => clock, sleep: async (ms: number) => void (sleeps.push(ms), (clock += ms)), sleeps };
  };

  it("waits out the free tier's 3 requests a minute, and reports the wait", async () => {
    const fake = fakeVoyage();
    const paced = freeTier();
    const voyage = voyageClient({ fetch: fake.fetch, apiKey: "k", ledger, job, ...paced });

    const calls = [];
    for (const text of ["one", "two", "three", "four"]) calls.push((await voyage.embed([text], "query")).call);

    expect(calls.map((call) => call.excludedMs)).toEqual([0, 0, 0, 61_000]);
    expect(paced.sleeps).toEqual([61_000]);
  });

  it("times only the provider answering: not our pacing, the spend ledger, or a request refused with 429 and the wait after it", async () => {
    const fake = fakeVoyage();
    let clock = 0;
    // Each attempt takes 200 ms. The fourth call is refused with 429, which Voyage sends with no
    // retry-after, then fails with 500, then succeeds.
    const statuses = [200, 200, 200, 429, 500, 200];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      clock += 200;
      const status = statuses.shift();
      return status === 200 ? fake.fetch(input, init) : new Response("", { status });
    };
    const slowLedger = ledger.withPlugin({ transformQuery: ({ node }) => node, transformResult: async ({ result }) => ((clock += 50), result) });
    const voyage = voyageClient({ fetch, apiKey: "k", ledger: slowLedger, job, tier: "free", now: () => clock, sleep: async (ms) => void (clock += ms) });

    const calls = [];
    for (const text of ["one", "two", "three", "four"]) {
      const started = clock;
      const { call } = await voyage.embed([text], "query");
      calls.push({ ...call, tookMs: clock - started });
    }

    // The fourth: the 500 and the second's backoff after it, then the answer.
    expect(calls.map((call) => call.latencyMs)).toEqual([200, 200, 200, 200 + 2_000 + 200]);
    for (const call of calls) expect(call.excludedMs).toBe(call.tookMs - call.latencyMs);
    expect(calls[0]?.excludedMs).toBeGreaterThan(0);
    expect(calls[3]?.tookMs).toBeGreaterThan(60_000);
  });

  // What Node's fetch throws, as observed on Node 22: an AbortSignal.timeout() that fires, and a
  // connection dropped before or during the reply.
  const timedOut = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");
  const dropped = () => new TypeError("fetch failed");

  it("sends a request again when it times out or its connection drops, keeping the time lost in latency", async () => {
    const fake = fakeVoyage();
    let clock = 0;
    const failures = [timedOut, dropped];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const failure = failures.shift();
      clock += failure ? 60_000 : 200;
      if (failure) throw failure();
      return fake.fetch(input, init);
    };
    const voyage = voyageClient({ fetch, apiKey: "k", ledger, job, tier: "1", now: () => clock, sleep: async (ms) => void (clock += ms) });

    const { embeddings, call } = await voyage.embed(["one"], "query");

    expect(embeddings).toHaveLength(1);
    expect(call.latencyMs).toBe(60_000 + 60_000 + 200);
    // Each attempt is reserved on its own; Voyage may have billed one that never answered, so
    // the two lost ones stay counted at their maximum.
    const spend = await ledger.selectFrom("spend").select(["cost_usd", "reserved_usd"]).orderBy("id").execute();
    expect(spend.map((row) => row.cost_usd)).toEqual([null, null, call.costUsd]);
    expect(voyage.lostRequests()).toBe(2);
  });

  it("leaves out of latency a request refused with 429, and the wait after it, before a request that got no answer", async () => {
    const fake = fakeVoyage();
    let clock = 0;
    // Each request takes 200 ms; the first is refused with 429 and a retry-after of 5 seconds, the
    // second gets no answer in 60 seconds, and the attempt after it is answered.
    const replies = ["429", "timeout", "answer"];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const reply = replies.shift();
      if (reply === "timeout") {
        clock += 60_000;
        throw timedOut();
      }
      clock += 200;
      return reply === "429" ? new Response("", { status: 429, headers: { "retry-after": "5" } }) : fake.fetch(input, init);
    };
    const voyage = voyageClient({ fetch, apiKey: "k", ledger, job, tier: "1", now: () => clock, sleep: async (ms) => void (clock += ms) });

    const { call } = await voyage.embed(["one"], "query");

    expect(call.latencyMs).toBe(60_000 + 200);
    expect(call.excludedMs).toBe(200 + 5_000);
  });

  it("gives up on a request that times out three times, and does not repeat other failures", async () => {
    let requests = 0;
    const alwaysTimesOut: typeof globalThis.fetch = async () => {
      requests++;
      throw timedOut();
    };
    const slow = voyageClient({ fetch: alwaysTimesOut, apiKey: "k", ledger, job, tier: "1" });
    await expect(slow.embed(["one"], "query")).rejects.toThrow("The request got no answer");
    expect(requests).toBe(3);
    expect(slow.lostRequests()).toBe(3);

    requests = 0;
    const refuses: typeof globalThis.fetch = async () => (requests++, new Response("bad request", { status: 400 }));
    const refused = voyageClient({ fetch: refuses, apiKey: "k", ledger, job, tier: "1" });
    await expect(refused.embed(["one"], "query")).rejects.toThrow("HTTP 400");
    expect(requests).toBe(1);
  });

  it("scores a rerank too large for one free-tier request over several, each document keeping its own score", async () => {
    const fake = fakeVoyage();
    const voyage = voyageClient({ fetch: fake.fetch, apiKey: "k", ledger, job, ...freeTier() });
    // About 4,000 tokens each at 3 bytes a token, so two fit a request of at most 9,000. In each
    // two-document request the second scores higher, and Voyage answers best first.
    const pad = "z".repeat(12_000);
    const documents = [`paris ${pad}`, `london ${pad}`, `berlin ${pad}`, `london move ${pad}`, `move ${pad}`];

    const { scores, calls } = await voyage.rerank("london move", documents);

    expect(scores).toEqual([0, 0.5, 0, 1, 0.5]);
    expect(calls).toHaveLength(3);
    expect(fake.requests.map((request) => z.object({ documents: z.array(z.string()) }).parse(request.body).documents.length)).toEqual([2, 2, 1]);
  });
});
