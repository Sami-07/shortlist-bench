import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { precisionAt, publishRun, readPublishedRun, recallAt, resumeBenchmark, runBenchmark } from "./bench";
import { BRIEFS, type Brief } from "./briefs";
import type { Database, PipelineDatabase, SiteDatabase } from "./db";
import { embedChunks } from "./embed";
import { writeFirm } from "./firm";
import { FUNNEL_SETTINGS } from "./funnel";
import type { QueryParser } from "./funnel-criteria";
import { PIPELINE_NAMES } from "./pipelines";
import { openTestDatabases } from "./test-database";
import { fixture } from "./test-firm";
import { fakeVoyage } from "./test-voyage";
import { voyageClient } from "./voyage";

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("recallAt", () => {
  it("is the share of the answer key found in the top k", () => {
    const ranking = [...range(1, 99), 500, 600, 700];
    expect(recallAt(100, ranking, [5, 50, 500, 600])).toBe(0.75);
  });

  it("is 1 when every answer-key person is in the top k, in any order", () => {
    expect(recallAt(100, [9, 3, 7], [7, 9])).toBe(1);
  });

  it("refuses an empty answer key, where recall means nothing", () => {
    expect(() => recallAt(100, [1, 2], [])).toThrow("empty answer key");
  });
});

describe("precisionAt", () => {
  it("is the share of the top k that is in the answer key", () => {
    expect(precisionAt(10, range(1, 40), [2, 4, 6, 8, 30])).toBe(0.4);
    expect(precisionAt(30, range(1, 40), [2, 4, 6, 8, 30, 31])).toBe(5 / 30);
  });

  it("counts empty places in a short ranking as misses", () => {
    expect(precisionAt(10, [1, 2, 3], [1, 2])).toBe(0.2);
  });
});

describe("the benchmark harness", () => {
  let owner: Kysely<Database>;
  let pipeline: Kysely<PipelineDatabase>;
  let site: Kysely<SiteDatabase>;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ owner, pipeline, site, close } = await openTestDatabases());
    await writeFirm(owner, fixture, BRIEFS);
  });
  afterEach(async () => {
    await close();
  });

  const t1 = BRIEFS.filter((brief) => brief.id === "T1");
  const plan = { briefs: t1, pipelines: ["keyword" as const], commit: "abc123", people: null };

  it("runs every brief through every pipeline and saves the scored run with its settings", async () => {
    const runId = await runBenchmark({ owner, pipeline }, plan);
    await publishRun(owner, runId);

    const run = await readPublishedRun(site);
    expect(run?.id).toBe(runId);
    expect(run?.settings).toEqual({
      commit: "abc123",
      firm: { seed: 0, people: 4 },
      depth: 100,
      people: null,
      pipelines: ["keyword"],
      briefs: [{ id: "T1", set: "test", family: 1, sentence: "Was VP Engineering at a Series B fintech between 2019 and 2022" }],
    });
    expect(run?.results).toEqual([
      {
        briefId: "T1",
        pipeline: "keyword",
        answerKeySize: 1,
        recallAt100: 1,
        precisionAt10: 0.1,
        precisionAt30: 1 / 30,
        latencyMs: expect.any(Number),
        costUsd: 0,
        usage: [],
        rankedPersonIds: [3, 2, 1],
      },
    ]);
    expect(run?.results[0]?.latencyMs).toBeGreaterThan(0);
  });

  it("shows nothing until a run is published", async () => {
    await runBenchmark({ owner, pipeline }, plan);
    expect(await readPublishedRun(site)).toBeNull();
  });

  it("keeps only one run published", async () => {
    const first = await runBenchmark({ owner, pipeline }, plan);
    const second = await runBenchmark({ owner, pipeline }, plan);

    await publishRun(owner, first);
    await publishRun(owner, second);

    expect((await readPublishedRun(site))?.id).toBe(second);
    await expect(owner.updateTable("bench.run").set({ published: true }).execute()).rejects.toThrow();
  });

  it("marks a run that stops part way as failed, and refuses to publish it", async () => {
    const unwritten: Brief = { ...t1[0], id: "X1" };
    await expect(runBenchmark({ owner, pipeline }, { ...plan, briefs: [unwritten] })).rejects.toThrow(
      "Brief X1 has no answer key",
    );
    const { rows } = await sql<{ id: number; status: string }>`select id, status from bench.run`.execute(owner);
    expect(rows).toMatchObject([{ status: "failed" }]);

    await expect(publishRun(owner, rows[0]?.id ?? 0)).rejects.toThrow("is failed, not finished");
    await expect(publishRun(owner, 999)).rejects.toThrow("Run 999 does not exist");
  });

  it("carries on a stopped run from its saved results, searching only what is missing", async () => {
    const fake = fakeVoyage();
    let refuse = true;
    const fetch: typeof globalThis.fetch = async (input, init) =>
      refuse ? new Response("bad request", { status: 400 }) : fake.fetch(input, init);
    const voyage = voyageClient({ fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    refuse = false;
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    refuse = true;
    const both = { ...plan, pipelines: ["keyword" as const, "vector" as const] };
    await expect(runBenchmark({ owner, pipeline, voyage }, both)).rejects.toThrow("HTTP 400");
    const [stopped] = await owner.selectFrom("bench.run").select(["id", "status"]).execute();
    expect(stopped?.status).toBe("failed");
    const embedded = fake.requests.length;

    refuse = false;
    await resumeBenchmark({ owner, pipeline, voyage }, stopped?.id ?? 0, "abc123");
    await publishRun(owner, stopped?.id ?? 0);

    const run = await readPublishedRun(site);
    expect(run?.results.map((result) => [result.briefId, result.pipeline, result.recallAt100])).toEqual([
      ["T1", "keyword", 1],
      ["T1", "vector", 1],
    ]);
    // Only Vector's query was embedded: Keyword's result was kept.
    expect(fake.requests.slice(embedded)).toHaveLength(1);
  });

  it("refuses to carry on a finished run, or a run of other code", async () => {
    const finished = await runBenchmark({ owner, pipeline }, plan);
    await expect(resumeBenchmark({ owner, pipeline }, finished, "abc123")).rejects.toThrow(`Run ${finished} is finished`);

    const unwritten: Brief = { ...t1[0], id: "X1" };
    await expect(runBenchmark({ owner, pipeline }, { ...plan, briefs: [unwritten] })).rejects.toThrow();
    const failed = finished + 1;
    await expect(resumeBenchmark({ owner, pipeline }, failed, "def456")).rejects.toThrow(
      `Run ${failed} ran the code at abc123, not def456`,
    );
    await expect(resumeBenchmark({ owner, pipeline }, failed, "abc123-dirty")).rejects.toThrow("uncommitted");
    await expect(resumeBenchmark({ owner, pipeline }, 999, "abc123")).rejects.toThrow("Run 999 does not exist");
  });

  it("limits a run to the people given: every pipeline searches only them, answer keys count only them, and the run says so", async () => {
    const voyage = voyageClient({ fetch: fakeVoyage().fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const limited = { ...plan, pipelines: [...PIPELINE_NAMES], people: [2, 3] };

    const parse: QueryParser = async () => ({
      criteria: [{ kind: "structured", field: "industry", value: ["fintech"], mustHave: true }],
      call: { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 100, costUsd: 0.00025, latencyMs: 800, excludedMs: 2 },
    });

    const runId = await runBenchmark({ owner, pipeline, voyage, parse }, limited);
    await publishRun(owner, runId);

    const run = await readPublishedRun(site);
    expect(run?.settings.people).toEqual([2, 3]);
    expect(run?.settings.funnel).toEqual({ ...FUNNEL_SETTINGS, parseModel: "claude-haiku-5-5", parseEffort: "low" });
    expect(run?.results.map((result) => [result.briefId, result.pipeline, result.answerKeySize])).toEqual(
      PIPELINE_NAMES.toSorted().map((name) => ["T1", name, 1]),
    );
    for (const result of run?.results ?? []) {
      expect(result.rankedPersonIds.toSorted()).toEqual([2, 3]);
      expect(result.recallAt100).toBe(1);
    }
    expect(run?.results.find((result) => result.pipeline === "hybrid_rerank")?.usage).toEqual([
      expect.objectContaining({ provider: "voyage", model: "voyage-4", inputTokens: expect.any(Number), costUsd: expect.any(Number) }),
      expect.objectContaining({ provider: "voyage", model: "rerank-3", inputTokens: expect.any(Number), costUsd: expect.any(Number) }),
    ]);
  });

  it("refuses, before any paid call or saving anything, a run using vectors while a chunk of the people in play has no embedding", async () => {
    const fake = fakeVoyage();
    const voyage = voyageClient({ fetch: fake.fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: [3] });
    const sent = fake.requests.length;

    for (const name of ["vector", "hybrid", "hybrid_rerank"] as const) {
      await expect(runBenchmark({ owner, pipeline, voyage }, { ...plan, pipelines: ["keyword", name] })).rejects.toThrow(
        "3 chunk texts of the people in play have no embedding: run pnpm embed",
      );
    }
    expect(fake.requests).toHaveLength(sent);
    expect(await owner.selectFrom("bench.run").select("id").execute()).toEqual([]);

    await runBenchmark({ owner, pipeline, voyage }, { ...plan, pipelines: ["vector"], people: [3] });
  });

  it("saves the people of a limited run in id order, so the order they were given in cannot hint at the answer key", async () => {
    const runId = await runBenchmark({ owner, pipeline }, { ...plan, people: [3, 1, 2] });
    await publishRun(owner, runId);

    expect((await readPublishedRun(site))?.settings.people).toEqual([1, 2, 3]);
  });

  it("refuses, before saving anything, a limited run with a brief that has nobody among the people given", async () => {
    const t2 = BRIEFS.filter((brief) => brief.id === "T2");

    await expect(runBenchmark({ owner, pipeline }, { ...plan, briefs: [...t1, ...t2], people: [1, 2] })).rejects.toThrow(
      "T1, T2 have no answer-key person among the 2 people in play",
    );
    expect(await owner.selectFrom("bench.run").select("id").execute()).toEqual([]);
  });
});
