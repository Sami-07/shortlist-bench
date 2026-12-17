import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { batchCheck, type BatchItem } from "./criteria-batch";
import { CHECK_SETTINGS } from "./criteria-check";
import type { Database } from "./db";
import { openTestDatabase } from "./test-database";

const item = (personId: number): BatchItem => ({
  customId: `D7-${personId}`,
  query: "current VPs of engineering at logistics companies",
  criteria: [{ kind: "structured", field: "level", value: ["VP"], mustHave: true }],
  record: { personId, name: `Person ${personId}`, headline: "VP Engineering at Ferro Freight", parts: [{ id: "profile", evidence: { kind: "profile" }, heading: "profile", text: "VP Engineering, Ferro Freight" }] },
});
const usage = { input_tokens: 800, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 1200 };
const succeeded = (customId: string) => ({
  custom_id: customId,
  result: {
    type: "succeeded",
    message: {
      content: [{ type: "text", text: JSON.stringify({ checks: [{ criterion: 1, source: "profile", quote: "VP Engineering", pass: true }] }) }],
      stop_reason: "end_turn",
      usage,
    },
  },
});
const counts = { processing: 0, succeeded: 1, errored: 0, canceled: 0, expired: 1 };

// Stands in for the Message Batches API: the batch is in progress at its first look, then ended.
const fakeBatches = () => {
  const calls: string[] = [];
  let looks = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (init?.method === "POST") return Response.json({ id: "msgbatch_1", processing_status: "in_progress", request_counts: { ...counts, processing: 2, succeeded: 0, expired: 0 }, results_url: null });
    if (url.endsWith("/msgbatch_1")) {
      looks++;
      return Response.json({ id: "msgbatch_1", processing_status: looks > 1 ? "ended" : "in_progress", request_counts: counts, results_url: "https://api.anthropic.com/v1/messages/batches/msgbatch_1/results" });
    }
    return new Response([succeeded("D7-1"), { custom_id: "D7-2", result: { type: "expired" } }].map((line) => JSON.stringify(line)).join("\n"));
  };
  return { fetch, calls };
};

describe("the criteria check by batch", () => {
  let ledger: Kysely<Database>;
  let folder: string;
  beforeEach(async () => {
    ledger = await openTestDatabase();
    folder = await mkdtemp(join(tmpdir(), "batch-"));
  });
  afterEach(async () => {
    await ledger.destroy();
    await rm(folder, { recursive: true });
  });
  const job = { name: "batch-test", budgetUsd: 1, log: () => {} };
  const spend = () => ledger.selectFrom("spend").select(["cost_usd", "settled_at"]).where("job", "=", "batch-test").execute();

  it("checks everyone in one batch at half price, reports requests that got no answer, and pays nothing twice when run again", async () => {
    const api = fakeBatches();
    const deps = { fetch: api.fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku, statePath: join(folder, "state.json"), sleep: async () => {} };

    const first = await batchCheck(deps, [item(1), item(2)]);

    expect(first.checks.get("D7-1")).toMatchObject({ personId: 1, outcome: "checked", results: [{ pass: true, source: { kind: "profile" } }] });
    expect(first.checks.get("D7-2")).toEqual({ personId: 2, outcome: "failed", problem: "the batch request expired", results: [] });
    const cost = (800 * 0.1 + 1200 * 0.01 + 200 * 0.5) / 2 / 1e6;
    expect(first.calls).toEqual([expect.objectContaining({ inputTokens: 2000, outputTokens: 200, cacheReadTokens: 1200, latencyMs: 0 })]);
    expect(first.calls[0]?.costUsd).toBeCloseTo(cost, 12);
    expect(await spend()).toEqual([{ cost_usd: expect.closeTo(cost, 12), settled_at: expect.any(Date) }]);

    const again = await batchCheck(deps, [item(1), item(2)]);

    expect(again.checks).toEqual(first.checks);
    expect(api.calls.filter((call) => call.startsWith("POST"))).toHaveLength(1);
    expect(await spend()).toHaveLength(1);
    await expect(batchCheck(deps, [item(1)])).rejects.toThrow("belongs to a different batch");
  });

  it("keeps the batch's raw results on disk when asked", async () => {
    const resultsPath = join(folder, "results.jsonl");
    const deps = { fetch: fakeBatches().fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku, statePath: join(folder, "state.json"), resultsPath, sleep: async () => {} };

    await batchCheck(deps, [item(1), item(2)]);

    const lines = (await readFile(resultsPath, "utf8")).split("\n").map((line): unknown => JSON.parse(line));
    expect(lines).toEqual([succeeded("D7-1"), { custom_id: "D7-2", result: { type: "expired" } }]);
  });

  it("fails, so passes nothing, a request the batch's results leave out", async () => {
    const deps = { fetch: fakeBatches().fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku, statePath: join(folder, "state.json"), sleep: async () => {} };

    const done = await batchCheck(deps, [item(1), item(2), item(3)]);

    expect(done.checks.get("D7-3")).toEqual({ personId: 3, outcome: "failed", problem: "the batch returned no result for it", results: [] });
  });

  it("keeps waiting for the batch when a look at it gets no answer", async () => {
    const api = fakeBatches();
    let lost = false;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (String(input).endsWith("/msgbatch_1") && !lost) {
        lost = true;
        throw new TypeError("fetch failed");
      }
      return api.fetch(input, init);
    };
    const deps = { fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku, statePath: join(folder, "state.json"), sleep: async () => {} };

    const done = await batchCheck(deps, [item(1), item(2)]);

    expect(done.checks.get("D7-1")).toMatchObject({ outcome: "checked" });
  });

  it("releases the reservation and starts afresh when creating the batch was refused", async () => {
    const api = fakeBatches();
    const refusing: typeof globalThis.fetch = async (input, init) => (init?.method === "POST" ? new Response("bad request", { status: 400 }) : api.fetch(input, init));
    const deps = { fetch: refusing, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku, statePath: join(folder, "state.json"), sleep: async () => {} };

    await expect(batchCheck(deps, [item(1), item(2)])).rejects.toThrow("refused with HTTP 400");
    expect(await spend()).toEqual([{ cost_usd: 0, settled_at: expect.any(Date) }]);
    const done = await batchCheck({ ...deps, fetch: api.fetch }, [item(1), item(2)]);

    expect(done.checks.get("D7-1")).toMatchObject({ outcome: "checked" });
  });

  it("refuses to make a second batch when the first may have been made without its id saved", async () => {
    const api = fakeBatches();
    const statePath = join(folder, "state.json");
    const deps = { fetch: api.fetch, apiKey: "k", ledger, job, settings: CHECK_SETTINGS.haiku, statePath, sleep: async () => {} };
    await batchCheck(deps, [item(1), item(2)]);
    const saved: unknown = JSON.parse(await readFile(statePath, "utf8"));
    if (typeof saved !== "object" || saved === null) throw new Error("The state file is not an object");
    await writeFile(statePath, JSON.stringify({ ...saved, batchId: null, settled: false }));

    await expect(batchCheck(deps, [item(1), item(2)])).rejects.toThrow("may have been created without its id being saved");
    expect(api.calls.filter((call) => call.startsWith("POST"))).toHaveLength(1);
  });
});
