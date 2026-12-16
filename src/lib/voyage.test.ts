import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Database } from "./db";
import { openTestDatabase } from "./test-database";
import { fakeVoyage } from "./test-voyage";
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
