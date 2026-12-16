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

    expect(calls.map((call) => call.waitedMs)).toEqual([0, 0, 0, 61_000]);
    expect(paced.sleeps).toEqual([61_000]);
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
