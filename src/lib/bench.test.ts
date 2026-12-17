import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { foundIn, precisionAt, publishRun, readExactly, readPublishedRun, recallAt, readRun, resumeBenchmark, runBenchmark, tallyAccepted, WARM_UP_QUERY, WHOLE_RUN, wholeRPrecision } from "./bench";
import { BRIEFS, matchesRule, type Brief } from "./briefs";
import { truthFacts } from "./criteria-truth";
import { CHECK_SETTINGS, type CriteriaChecker } from "./criteria-check";
import type { Database, PipelineDatabase, SiteDatabase } from "./db";
import { embedChunks } from "./embed";
import { writeFirm } from "./firm";
import { REVIEWS } from "./full-funnel";
import { FUNNEL_SETTINGS } from "./funnel";
import type { Criterion, QueryParser } from "./funnel-criteria";
import { HIVE_CHECK_SETTINGS, hiveChecker } from "./judge-hive";
import { NOTES_MODEL, openHive } from "./notes-hive";
import { PIPELINE_NAMES, pipelineLabel, type FullFunnelName } from "./pipelines";
import { readRunExtras } from "./results";
import { CriteriaTruth, SearchDetail } from "./search-detail";
import { openTestDatabases } from "../test-helpers/test-database";
import { fixture } from "../test-helpers/test-firm";
import { fakeHive } from "../test-helpers/test-hive";
import { fakeVoyage } from "../test-helpers/test-voyage";
import { ProviderCall, usd } from "./spend";
import { voyageClient } from "./voyage";

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("foundIn", () => {
  it("counts the answer-key people in the top k", () => {
    expect(foundIn(100, [...range(1, 99), 500, 600, 700], [5, 50, 500, 600])).toBe(3);
  });
});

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

describe("wholeRPrecision", () => {
  // The full funnel read people 1 and 2 of its order and passed 2.
  const checked = (personId: number) => ({ personId, rank: 0, outcome: "checked" as const, problem: null, results: [], passesMustHaves: personId === 2 });
  const detail = (reachable: number[]) => ({ criteria: [], lanes: { structured: [], notes: [] }, checked: [checked(1), checked(2)], reachable });

  it("is known past the stored top 100 from the full funnel's whole order", () => {
    // Its ranking is 2, 1, 3, 4 ...: the top 101 is people 1 to 101, all in the answer key.
    expect(wholeRPrecision(detail(range(1, 150)), REVIEWS.adaptive, range(1, 101))).toBe(1);
    expect(wholeRPrecision(detail(range(1, 150)), REVIEWS.adaptive, [1, 3])).toBe(0.5);
  });

  it("is unknown past the order when the order is not the whole pool", () => {
    expect(wholeRPrecision(detail(range(1, REVIEWS.adaptive.depth)), REVIEWS.adaptive, range(1, REVIEWS.adaptive.depth + 1))).toBeNull();
    expect(wholeRPrecision(detail(range(1, 150)), REVIEWS.adaptive, range(1, REVIEWS.adaptive.depth + 1))).toBe(150 / (REVIEWS.adaptive.depth + 1));
  });
});

describe("tallyAccepted", () => {
  const person = (personId: number, passesMustHaves: boolean, outcome: "checked" | "failed" = "checked") => ({ personId, rank: personId, outcome, problem: null, results: [], passesMustHaves });

  it("counts, over everyone each check read, who it accepted wrongly and which right people it turned down", () => {
    const totals = tallyAccepted([
      // Accepts 1 and 2 of the key and 7, 8 outside it; turns down 3 of the key, and 4 of it gets no answer.
      { checked: [person(1, true), person(7, true), person(2, true), person(3, false), person(8, true), person(4, false, "failed"), person(9, false)], answerKey: [1, 2, 3, 4, 5] },
      { checked: [person(5, true), person(6, false)], answerKey: [5] },
      { checked: [], answerKey: [1] },
    ]);
    // The first search is half right and the second all right; the third accepted nobody, so it has no share.
    expect(totals).toEqual({ searches: 3, searchesNoneWrong: 2, accepted: 5, acceptedWrongly: 2, rightRead: 5, rightTurnedDown: 2, averageRightShare: 0.75 });
  });
});

describe("readExactly", () => {
  const facts = truthFacts(fixture);
  const t1 = BRIEFS.find((brief) => brief.id === "T1");
  const key = fixture.people.filter((person) => t1 && matchesRule(t1.rule, person, facts.index)).map((person) => person.id);
  const job = (field: Criterion["field"], value: string[]): Criterion => ({ kind: "structured", field, value, mustHave: true });

  it("is true only when the must-haves pick exactly the answer key's people", () => {
    if (!t1) throw new Error("No T1");
    const right = [job("level", ["VP"]), job("function", ["Engineering"]), job("industry", ["fintech"]), job("funding_stage", ["Series B"]), job("years", ["2019-2022"])];
    expect(readExactly(right, t1.rule, facts, key)).toBe(true);
    expect(readExactly([job("industry", ["fintech"])], t1.rule, facts, key)).toBe(false);
    // A preference rules nobody out.
    expect(readExactly([...right, { ...job("headquarters", ["Mars"]), mustHave: false }], t1.rule, facts, key)).toBe(true);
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
  // What counts as the whole run when these tests publish one: T1 through the pipelines given.
  const wholeT1 = (...pipelines: string[]) => ({ whole: { briefs: ["T1"], pipelines } });

  it("runs every brief through every pipeline and saves the scored run with its settings", async () => {
    const runId = await runBenchmark({ owner, pipeline }, plan);
    await publishRun(owner, runId, wholeT1("keyword"));

    const run = await readPublishedRun(site);
    expect(run?.id).toBe(runId);
    expect(run?.settings).toEqual({
      commit: "abc123",
      firm: { seed: 0, people: 4 },
      depth: 100,
      people: null,
      pipelines: ["keyword"],
      briefs: [{ id: "T1", set: "test", family: 1, sentence: "Was VP Engineering at a Series B fintech between 2019 and 2022" }],
      batchPipelines: [],
      data: expect.stringMatching(/^[0-9a-f]{32}$/),
      resumedAt: [],
      lostRequests: 0,
    });
    expect(run?.results).toEqual([
      {
        briefId: "T1",
        pipeline: "keyword",
        answerKeySize: 1,
        foundInTop100: 1,
        recallAt100: 1,
        precisionAt10: 0.1,
        precisionAt30: 1 / 30,
        latencyMs: expect.any(Number),
        costUsd: 0,
        stoppedAtLimit: false,
      },
    ]);
    expect(run?.results[0]?.latencyMs).toBeGreaterThan(0);
  });

  it("reads of the published run only the columns the Results and Misses pages show, not each search's whole detail", async () => {
    const runId = await runBenchmark({ owner, pipeline }, plan);
    await sql`update bench.result set detail = '{"stoppedAtLimit": true, "checked": []}'::jsonb where run_id = ${runId}`.execute(owner);
    await publishRun(owner, runId, wholeT1("keyword"));
    // The columns of every row the reads get back from the database.
    const watching = () => {
      const columns = new Set<string>();
      const watched = site.withPlugin({
        transformQuery: ({ node }) => node,
        transformResult: async ({ result }) => {
          for (const row of result.rows) for (const column of Object.keys(row)) columns.add(column);
          return result;
        },
      });
      return { columns, watched };
    };

    const published = watching();
    const run = await readPublishedRun(published.watched);
    const extras = watching();
    await readRunExtras(extras.watched, runId);

    expect(run?.results.map((result) => result.stoppedAtLimit)).toEqual([true]);
    for (const unread of ["detail", "usage", "ranked_person_ids", "criteria_truth"]) expect(published.columns).not.toContain(unread);
    // The run's settings are read once, with the run; the extras need only which pipelines ran by batch.
    expect(extras.columns).not.toContain("settings");
  });

  it("shows nothing until a run is published", async () => {
    await runBenchmark({ owner, pipeline }, plan);
    expect(await readPublishedRun(site)).toBeNull();
  });

  it("keeps only one run published", async () => {
    const first = await runBenchmark({ owner, pipeline }, plan);
    const second = await runBenchmark({ owner, pipeline }, plan);

    await publishRun(owner, first, wholeT1("keyword"));
    await publishRun(owner, second, wholeT1("keyword"));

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

  const timedOut = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");

  it("carries on a stopped run from its saved results, searching only what is missing, and records that it did", async () => {
    const fake = fakeVoyage();
    const [first, second] = BRIEFS.filter((brief) => brief.id === "T1" || brief.id === "T2");
    // Every request for the second brief gets no answer until the run is carried on.
    let losing = true;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (losing && typeof init?.body === "string" && second && init.body.includes(second.sentence)) throw timedOut();
      return fake.fetch(input, init);
    };
    const voyage = voyageClient({ fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    // The test firm holds no one for T2, so it is given an answer key here.
    await owner.insertInto("hidden.answer_key").values({ brief_id: "T2", person_id: 2 }).execute();
    const twoBriefs = { ...plan, briefs: [...t1, ...BRIEFS.filter((brief) => brief.id === "T2")], pipelines: ["hybrid_rerank" as const] };
    await expect(runBenchmark({ owner, pipeline, voyage }, twoBriefs)).rejects.toThrow("The request got no answer");
    const [stopped] = await owner.selectFrom("bench.run").select(["id", "status"]).execute();
    expect(stopped?.status).toBe("failed");
    const sent = fake.requests.length;

    losing = false;
    const logged: string[] = [];
    await resumeBenchmark({ owner, pipeline, voyage }, stopped?.id ?? 0, "abc123", (line) => logged.push(line));
    await publishRun(owner, stopped?.id ?? 0, { whole: { briefs: ["T1", "T2"], pipelines: ["hybrid_rerank"] } });

    const run = await readPublishedRun(site);
    expect(run?.results.map((result) => [result.briefId, result.pipeline, result.recallAt100])).toEqual([
      ["T1", "hybrid_rerank", 1],
      ["T2", "hybrid_rerank", 1],
    ]);
    // The warm-up's embedding and rerank, then the second brief's: the first brief's result was kept.
    const carriedOn = fake.requests.slice(sent).map((request) => JSON.stringify(request.body));
    expect(carriedOn).toHaveLength(4);
    expect(carriedOn.filter((body) => first && body.includes(first.sentence))).toEqual([]);
    expect(run?.settings.resumedAt).toEqual([expect.any(String)]);
    expect(run?.settings.lostRequests).toBe(3);
    // The run total printed after the second brief counts the first brief's cost too.
    const [kept, searched] = run?.results.map((result) => result.costUsd) ?? [];
    expect(usd((kept ?? 0) + (searched ?? 0))).not.toBe(usd(searched ?? 0));
    expect(logged.at(-1)).toContain(`run total ${usd((kept ?? 0) + (searched ?? 0))}`);
  });

  it("holds a lock for the whole run, and refuses to start or carry on a run while another process holds it", async () => {
    // PGlite has one session, which can always take a lock it already holds, so a process that
    // finds the lock taken is played by a connection whose lock query answers false.
    const takenElsewhere = owner.withPlugin({
      transformQuery: ({ node }) =>
        node.kind === "RawNode" && node.sqlFragments.join("").includes("pg_try_advisory_lock") ? sql`select false as locked`.toOperationNode() : node,
      transformResult: async ({ result }) => result,
    });
    const advisoryLocks = async () => (await sql<{ count: number }>`select count(*)::int as count from pg_locks where locktype = 'advisory'`.execute(owner)).rows[0]?.count;
    const fake = fakeVoyage();
    const during: { locks: number | undefined; resumed: unknown }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const [running] = await owner.selectFrom("bench.run").select("id").where("status", "=", "running").execute();
      if (running) {
        const resumed = await resumeBenchmark({ owner: takenElsewhere, pipeline }, running.id, "abc123").catch((error: unknown) => error);
        during.push({ locks: await advisoryLocks(), resumed });
      }
      return fake.fetch(input, init);
    };
    const voyage = voyageClient({ fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });

    const runId = await runBenchmark({ owner, pipeline, voyage }, { ...plan, pipelines: ["vector"] });

    expect(during).toHaveLength(2);
    for (const moment of during) {
      expect(moment.locks).toBe(1);
      expect(moment.resumed).toEqual(new Error("Another benchmark is running against this database: wait for it to end, then run this again"));
    }
    expect(await advisoryLocks()).toBe(0);
    expect(await owner.selectFrom("bench.run").select(["id", "status"]).execute()).toEqual([{ id: runId, status: "finished" }]);
    await expect(runBenchmark({ owner: takenElsewhere, pipeline }, plan)).rejects.toThrow("Another benchmark is running");
    expect(await owner.selectFrom("bench.run").select("id").execute()).toEqual([{ id: runId }]);
  });

  it("refuses to carry on a run once the chunks or embeddings it searched have changed", async () => {
    const unwritten: Brief = { ...t1[0], id: "X1" };
    await expect(runBenchmark({ owner, pipeline }, { ...plan, briefs: [unwritten] })).rejects.toThrow("Brief X1 has no answer key");
    const [stopped] = await owner.selectFrom("bench.run").select("id").execute();
    const runId = stopped?.id ?? 0;
    // Unchanged, it gets as far as the search that stopped it.
    await expect(resumeBenchmark({ owner, pipeline }, runId, "abc123")).rejects.toThrow("Brief X1 has no answer key");

    await owner.insertInto("visible.chunk_embedding").values({ body_hash: Buffer.alloc(32), embedding: JSON.stringify(new Array(512).fill(0)) }).execute();
    await expect(resumeBenchmark({ owner, pipeline }, runId, "abc123")).rejects.toThrow(`The chunks or embeddings have changed since run ${runId} started`);
    await owner.deleteFrom("visible.chunk_embedding").execute();
    await expect(resumeBenchmark({ owner, pipeline }, runId, "abc123")).rejects.toThrow("Brief X1 has no answer key");

    await owner.updateTable("visible.chunk").set({ body: "Changed" }).where("person_id", "=", 1).where("kind", "=", "profile").execute();
    await expect(resumeBenchmark({ owner, pipeline }, runId, "abc123")).rejects.toThrow(`The chunks or embeddings have changed since run ${runId} started`);
  });

  it("searches once with each pipeline before timing any, then starts each brief with the next pipeline", async () => {
    const fake = fakeVoyage();
    const voyage = voyageClient({ fetch: fake.fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const sent = fake.requests.length;
    await owner.insertInto("hidden.answer_key").values({ brief_id: "T2", person_id: 2 }).execute();
    const twoBriefs = { ...plan, briefs: [...t1, ...BRIEFS.filter((brief) => brief.id === "T2")], pipelines: ["keyword" as const, "vector" as const] };
    const logged: string[] = [];

    const runId = await runBenchmark({ owner, pipeline, voyage }, twoBriefs, (line) => logged.push(line));

    expect(logged.map((line) => line.split(":")[0])).toEqual([expect.stringMatching(/^Warmed up/), "T1 Keyword search", "T1 Meaning search", "T2 Meaning search", "T2 Keyword search"]);
    // The warm-up's query was embedded too, but saved no result.
    expect(fake.requests.slice(sent)).toHaveLength(3);
    expect(await owner.selectFrom("bench.result").select("brief_id").where("run_id", "=", runId).execute()).toHaveLength(4);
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
    const limited = { ...plan, pipelines: [...PIPELINE_NAMES], people: [2, 3], review: REVIEWS.fixed };

    const parse: QueryParser = async () => ({
      criteria: [{ kind: "structured", field: "industry", value: ["fintech"], mustHave: true }],
      call: { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 100, costUsd: 0.00025, latencyMs: 800, excludedMs: 2 },
    });

    // Passes Lars Jensen (2) on every criterion and fails everyone else, noting how many it read.
    const reads: number[] = [];
    const checker: CriteriaChecker = {
      settings: CHECK_SETTINGS.haiku,
      check: async (_query, criteria, records) => {
        reads.push(records.length);
        return {
          checks: records.map((record) => ({
            personId: record.personId,
            outcome: "checked",
            problem: null,
            results: criteria.map(() => ({ pass: record.personId === 2, quote: null, source: null, partId: null, unproven: false })),
          })),
          calls: [],
          latencyMs: 1,
        };
      },
    };
    const checkers = { full_funnel_haiku: checker, full_funnel_sonnet: { ...checker, settings: CHECK_SETTINGS.sonnet }, full_funnel_deepseek: { ...checker, settings: HIVE_CHECK_SETTINGS } };

    const logged: string[] = [];
    const runId = await runBenchmark({ owner, pipeline, voyage, parse, checkers, hidden: fixture }, limited, (line) => logged.push(line));
    // Each full funnel passed Lars Jensen and failed Mei Tanaka, who both work at fintechs.
    expect(logged.at(-1)).toMatch(/^Agreement with the hidden facts over the run: .+ 50\.0% \(1 of 2 verdicts\), .+ 50\.0% \(1 of 2 verdicts\), .+ 50\.0% \(1 of 2 verdicts\)\.$/);
    // Had it stopped, it could not be carried on with the Haiku funnel checking on Sonnet.
    await owner.updateTable("bench.run").set({ status: "failed" }).where("id", "=", runId).execute();
    const otherModel = { ...checkers, full_funnel_haiku: { ...checker, settings: CHECK_SETTINGS.sonnet } };
    await expect(resumeBenchmark({ owner, pipeline, voyage, parse, checkers: otherModel, hidden: fixture }, runId, "abc123")).rejects.toThrow(
      `Run ${runId} ran the criteria check with other settings than these`,
    );
    await owner.updateTable("bench.run").set({ status: "finished" }).where("id", "=", runId).execute();
    // Published by hand: a sample run is never published, but this checks what the site reads of a run.
    await owner.updateTable("bench.run").set({ published: true }).where("id", "=", runId).execute();

    // Each full funnel's warm-up checks one person; its search of T1 checks both people in play.
    expect(reads).toEqual([1, 1, 1, 2, 2, 2]);
    const saved = await owner
      .selectFrom("bench.result")
      .select(["detail", "criteria_truth"])
      .where("run_id", "=", runId)
      .where("pipeline", "=", "full_funnel_haiku")
      .executeTakeFirstOrThrow();
    // Both work at fintechs: the checker was right to pass Lars Jensen (2), wrong to fail Mei Tanaka (3).
    expect(SearchDetail.parse(saved.detail).checked.map((person) => [person.personId, person.passesMustHaves])).toEqual([
      [2, true],
      [3, false],
    ]);
    expect(CriteriaTruth.parse(saved.criteria_truth)).toEqual([
      { personId: 2, truth: [true] },
      { personId: 3, truth: [true] },
    ]);

    const run = await readPublishedRun(site);
    expect(run?.settings.people).toEqual([2, 3]);
    expect(run?.settings.funnel).toEqual({ ...FUNNEL_SETTINGS, parseModel: "claude-haiku-5-5", parseEffort: "low" });
    expect(run?.settings.criteriaCheck).toEqual({
      ...REVIEWS.fixed,
      pipelines: { full_funnel_haiku: CHECK_SETTINGS.haiku, full_funnel_sonnet: CHECK_SETTINGS.sonnet, full_funnel_deepseek: HIVE_CHECK_SETTINGS },
    });
    // What the Results page reads beside the scores: no batched pipeline, every result's R-precision
    // (T1's answer key here is Mei Tanaka (3) alone, so it is whether she ranks first), and no recall
    // by review depth, which pnpm bench:complete adds once it has checked past the live review.
    const extras = await readRunExtras(site, runId);
    expect(extras.batchPipelines).toEqual([]);
    expect(extras.recallByDepth).toEqual([]);
    const rankings = await owner.selectFrom("bench.result").select(["pipeline", "ranked_person_ids", "usage"]).where("run_id", "=", runId).orderBy("pipeline").execute();
    expect(extras.rPrecision.toSorted((a, b) => a.pipeline.localeCompare(b.pipeline))).toEqual(
      rankings.map((result) => ({ briefId: "T1", pipeline: result.pipeline, rPrecision: result.ranked_person_ids[0] === 3 ? 1 : 0 })),
    );
    expect(extras.rPrecision.find((row) => row.pipeline === "full_funnel_haiku")?.rPrecision).toBe(0);
    expect(run?.results.map((result) => [result.briefId, result.pipeline, result.answerKeySize])).toEqual(
      PIPELINE_NAMES.toSorted().map((name) => ["T1", name, 1]),
    );
    for (const result of run?.results ?? []) expect(result.recallAt100).toBe(1);
    for (const result of rankings) expect(result.ranked_person_ids.toSorted()).toEqual([2, 3]);
    expect(rankings.find((result) => result.pipeline === "hybrid_rerank")?.usage).toEqual([
      expect.objectContaining({ provider: "voyage", model: "voyage-4", inputTokens: expect.any(Number), costUsd: expect.any(Number) }),
      expect.objectContaining({ provider: "voyage", model: "rerank-3", inputTokens: expect.any(Number), costUsd: expect.any(Number) }),
    ]);
  });

  it("reviews with the adaptive review when the plan names none, and refuses it on Sonnet before saving anything", async () => {
    const voyage = voyageClient({ fetch: fakeVoyage().fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const parse: QueryParser = async () => ({
      criteria: [{ kind: "structured", field: "industry", value: ["fintech"], mustHave: true }],
      call: { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 100, costUsd: 0.00025, latencyMs: 800, excludedMs: 2 },
    });
    const pageSizes: (number | undefined)[] = [];
    const checker: CriteriaChecker = {
      settings: CHECK_SETTINGS.haiku,
      check: async (_query, criteria, records, _onCheck, pages) => {
        pageSizes.push(pages?.size);
        const checks = records.map((record) => ({
          personId: record.personId,
          outcome: "checked" as const,
          problem: null,
          results: criteria.map(() => ({ pass: false, quote: null, source: null, partId: null, unproven: false })),
        }));
        return { checks, calls: [], latencyMs: 1 };
      },
    };
    const connections = { owner, pipeline, voyage, parse, checkers: { full_funnel_haiku: checker, full_funnel_sonnet: { ...checker, settings: CHECK_SETTINGS.sonnet } }, hidden: fixture };

    const d1 = BRIEFS.filter((brief) => brief.id === "D1");
    await expect(runBenchmark(connections, { ...plan, briefs: d1, pipelines: ["full_funnel_sonnet"] })).rejects.toThrow(
      /^A review of up to 1000 people on .+ could reserve \$.+ or more in one search, more than Anthropic's cap of \$15\.00/,
    );
    expect(await owner.selectFrom("bench.run").select("id").execute()).toEqual([]);

    const runId = await runBenchmark(connections, { ...plan, pipelines: ["full_funnel_haiku"] });
    expect((await readRun(owner, runId))?.settings.criteriaCheck).toEqual({ ...REVIEWS.adaptive, pipelines: { full_funnel_haiku: CHECK_SETTINGS.haiku } });
    // The notes lane finds all four people of the fixture firm, so T1's one right person was in reach.
    expect((await readRun(owner, runId))?.settings.rightInReach).toEqual({ full_funnel_haiku: { T1: 1 } });
    // The warm-up reviews one person; the brief's search reads pages of 10.
    expect(pageSizes).toEqual([1, REVIEWS.adaptive.pageSize]);
  });

  it("saves the DeepSeek full funnel's checker settings, verdicts, tokens and cost, and carries it on after a stop", async () => {
    const voyage = voyageClient({ fetch: fakeVoyage().fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const parse: QueryParser = async () => ({
      criteria: [{ kind: "structured", field: "industry", value: ["fintech"], mustHave: true }],
      call: { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 100, costUsd: 0.00025, latencyMs: 800, excludedMs: 2 },
    });
    await owner.insertInto("hidden.answer_key").values({ brief_id: "T2", person_id: 2 }).execute();
    const t2 = BRIEFS.filter((brief) => brief.id === "T2");
    // Hive answers every check of T2 with an error until the run is carried on, once T1's search,
    // which runs at the same time, is saved; if it is not within 10 seconds, the test says so below.
    const hive = fakeHive(() => false);
    let refusing = true;
    let refusedBeforeT1Saved = false;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (!refusing || !t2[0] || !String(init?.body).includes(t2[0].sentence)) return hive.fetch(input, init);
      const deadline = Date.now() + 10_000;
      while (!(await owner.selectFrom("bench.result").select("brief_id").where("brief_id", "=", "T1").executeTakeFirst())) {
        if (Date.now() > deadline) {
          refusedBeforeT1Saved = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return new Response("Bad Request", { status: 400 });
    };
    // Each process opens Hive afresh, as the bench script does.
    const connections = () => {
      const job = { name: "criteria-check-deepseek", budgetUsd: 1, log: () => {}, quiet: true };
      const opened = openHive({ db: owner, job, fetch, apiKey: "test", requestsPerSecond: 1000, sleep: async () => {}, now: Date.now, log: () => {} });
      return { owner, pipeline, voyage, parse, checkers: { full_funnel_deepseek: hiveChecker(opened, Date.now) }, hidden: fixture };
    };

    await expect(runBenchmark(connections(), { ...plan, briefs: [...t1, ...t2], pipelines: ["full_funnel_deepseek"] })).rejects.toThrow("Hive answered HTTP 400");
    expect(refusedBeforeT1Saved, "T1's search was not saved within 10 seconds of T2's first check").toBe(false);
    const [stopped] = await owner.selectFrom("bench.run").select(["id", "status"]).execute();
    expect(stopped?.status).toBe("failed");
    refusing = false;
    const askedBefore = hive.asked.length;
    await resumeBenchmark(connections(), stopped?.id ?? 0, "abc123");

    const run = await readRun(owner, stopped?.id ?? 0);
    expect(run?.status).toBe("finished");
    expect(run?.settings.criteriaCheck).toEqual({ ...REVIEWS.adaptive, pipelines: { full_funnel_deepseek: HIVE_CHECK_SETTINGS } });
    expect(run?.settings.deepseekAtOnce).toBe(3);
    expect(run?.settings.resumedAt).toEqual([expect.any(String)]);
    const rows = await owner.selectFrom("bench.result").select(["brief_id", "usage", "detail", "criteria_truth", "r_precision"]).where("run_id", "=", stopped?.id ?? 0).orderBy("brief_id").execute();
    expect(rows.map((row) => row.brief_id)).toEqual(["T1", "T2"]);
    for (const row of rows) {
      const detail = SearchDetail.parse(row.detail);
      const checks = ProviderCall.array().parse(row.usage).filter((call) => call.provider === "deepseek");
      expect(detail.checked.length).toBeGreaterThan(0);
      expect(detail.checked.every((person) => person.outcome === "checked")).toBe(true);
      expect(checks.map((call) => [call.model, call.personId])).toEqual(detail.checked.map((person) => [NOTES_MODEL, person.personId]));
      expect(checks.every((call) => call.inputTokens > 0 && call.outputTokens > 0 && call.costUsd > 0)).toBe(true);
      expect(row.criteria_truth).not.toBeNull();
      expect(row.r_precision).not.toBeNull();
    }
    // Carrying on searched only T2, after the warm-up's one person: T1's search was kept.
    expect(hive.asked.length - askedBefore).toBe(1 + SearchDetail.parse(rows[1]?.detail).checked.length);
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

    expect((await readRun(owner, runId))?.settings.people).toEqual([1, 2, 3]);
  });

  it("refuses, before saving anything, a limited run with a brief that has nobody among the people given", async () => {
    const t2 = BRIEFS.filter((brief) => brief.id === "T2");

    await expect(runBenchmark({ owner, pipeline }, { ...plan, briefs: [...t1, ...t2], people: [1, 2] })).rejects.toThrow(
      "T1, T2 have no answer-key person among the 2 people in play",
    );
    expect(await owner.selectFrom("bench.run").select("id").execute()).toEqual([]);
  });

  it("publishes a test run reviewed adaptively only once its batch step is done, with the findings written for it", async () => {
    const voyage = voyageClient({ fetch: fakeVoyage().fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const parse: QueryParser = async () => ({
      criteria: [{ kind: "structured", field: "industry", value: ["fintech"], mustHave: true }],
      call: { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 100, costUsd: 0.00025, latencyMs: 800, excludedMs: 2 },
    });
    const checker: CriteriaChecker = {
      settings: CHECK_SETTINGS.haiku,
      check: async (_query, criteria, records) => ({
        checks: records.map((record) => ({ personId: record.personId, outcome: "checked" as const, problem: null, results: criteria.map(() => ({ pass: false, quote: null, source: null, partId: null, unproven: false })) })),
        calls: [],
        latencyMs: 1,
      }),
    };
    const runId = await runBenchmark({ owner, pipeline, voyage, parse, checkers: { full_funnel_haiku: checker }, hidden: fixture }, { ...plan, pipelines: ["full_funnel_haiku"] });

    const whole = wholeT1("full_funnel_haiku").whole;
    await expect(publishRun(owner, runId, { whole })).rejects.toThrow(
      `Run ${runId} lacks its second step: the batch checks past adaptive review, and Sonnet's unless it is left out with --without-sonnet. See what they cost with pnpm bench:complete ${runId} --plan`,
    );
    expect(await readPublishedRun(site)).toBeNull();

    await sql`update bench.run set settings = settings || '{"reviewSweep": {"depth": 300, "api": "batch", "costUsd": 0.5, "commit": "def456"}}'::jsonb where id = ${runId}`.execute(owner);
    const finding = { title: "Checking people one by one finds more of them", body: "Written by hand from the run." };
    await expect(publishRun(owner, runId, { whole, findings: Array.from({ length: 5 }, () => finding) })).rejects.toThrow();
    const withExtraKey = { ...finding, note: "an extra key" };
    await expect(publishRun(owner, runId, { whole, findings: [withExtraKey] })).rejects.toThrow();
    await expect(publishRun(owner, runId, { whole, findings: [{ ...finding, body: " " }] })).rejects.toThrow();
    expect(await readPublishedRun(site)).toBeNull();

    // Who the check read and accepted, set by hand: the answer-key person and one other accepted,
    // a third person turned down.
    const [right] = await owner.selectFrom("hidden.answer_key").select("person_id").where("brief_id", "=", "T1").execute();
    const others = [1, 2, 3, 4].filter((id) => id !== right?.person_id);
    const checked = [right?.person_id ?? 0, others[0] ?? 0, others[1] ?? 0].map((personId, i) => ({ personId, rank: i + 1, outcome: "checked", problem: null, results: [], passesMustHaves: i < 2 }));
    await sql`update bench.result set detail = jsonb_set(detail, '{checked}', ${JSON.stringify(checked)}::jsonb) where run_id = ${runId}`.execute(owner);
    const reason = { what: "Too senior.", people: 1 };
    await expect(publishRun(owner, runId, { whole, findings: [finding], wronglyAccepted: { pipeline: "full_funnel_haiku", reasons: [{ ...reason, people: 2 }] } })).rejects.toThrow(
      `The reasons explain 2 people, but full_funnel_haiku accepted 1 wrongly in run ${runId}`,
    );
    await expect(publishRun(owner, runId, { whole, wronglyAccepted: { pipeline: "full_funnel_deepseek", reasons: [reason] } })).rejects.toThrow(
      `Run ${runId} has no full funnel full_funnel_deepseek`,
    );
    expect(await readPublishedRun(site)).toBeNull();

    await expect(publishRun(owner, runId, { whole, hidden: { ...fixture, seed: 9 } })).rejects.toThrow(`Run ${runId} searched another firm than the hidden facts given`);
    await publishRun(owner, runId, { whole, findings: [finding], wronglyAccepted: { pipeline: "full_funnel_haiku", reasons: [reason] }, hidden: fixture });

    const published = await readPublishedRun(site);
    expect(published?.id).toBe(runId);
    expect((await readRunExtras(site, runId)).findings).toEqual([finding]);
    expect(published?.settings.accepted).toEqual({
      totals: { full_funnel_haiku: { searches: 1, searchesNoneWrong: 0, accepted: 2, acceptedWrongly: 1, rightRead: 1, rightTurnedDown: 0, averageRightShare: 0.5 } },
      reasons: { pipeline: "full_funnel_haiku", reasons: [reason] },
    });
    expect(published?.settings.reviewSweep).toEqual({ depth: 300, api: "batch", costUsd: 0.5, commit: "def456" });
    // The parser read T1 as "fintech", which picks more people than its answer key.
    expect(published?.settings.reading).toEqual({ full_funnel_haiku: { searches: 1, misread: ["T1"] } });
  });

  it("publishes a whole test run without the Sonnet full funnel only when it was left out by choice", async () => {
    const runId = await runBenchmark({ owner, pipeline }, plan);
    const whole = wholeT1("keyword", "full_funnel_sonnet");
    await expect(publishRun(owner, runId, whole)).rejects.toThrow(`Run ${runId} searched 1 of the 1 test briefs, without full_funnel_sonnet`);

    await sql`update bench.run set settings = settings || '{"sonnetLeftOut": true}'::jsonb where id = ${runId}`.execute(owner);
    await publishRun(owner, runId, whole);
    expect((await readPublishedRun(site))?.id).toBe(runId);
    await expect(publishRun(owner, runId, wholeT1("keyword", "vector", "full_funnel_sonnet"))).rejects.toThrow("without vector:");
  });

  it("publishes only a whole test run of the whole firm", async () => {
    const t1Run = await runBenchmark({ owner, pipeline }, plan);
    await expect(publishRun(owner, t1Run)).rejects.toThrow(`Run ${t1Run} searched 1 of the ${WHOLE_RUN.briefs.length} test briefs, without vector, hybrid, hybrid_rerank, funnel, full_funnel_haiku, full_funnel_sonnet, full_funnel_deepseek: only a whole test run can be published`);
    await expect(publishRun(owner, t1Run, wholeT1("keyword", "vector"))).rejects.toThrow(`Run ${t1Run} searched 1 of the 1 test briefs, without vector`);

    const sample = await runBenchmark({ owner, pipeline }, { ...plan, people: [1, 2, 3] });
    await expect(publishRun(owner, sample, wholeT1("keyword"))).rejects.toThrow(`Run ${sample} searched only a sample of the firm`);

    await owner.insertInto("hidden.answer_key").values({ brief_id: "D1", person_id: 1 }).onConflict((conflict) => conflict.doNothing()).execute();
    const withDev = await runBenchmark({ owner, pipeline }, { ...plan, briefs: [...t1, ...BRIEFS.filter((brief) => brief.id === "D1")] });
    await expect(publishRun(owner, withDev, wholeT1("keyword"))).rejects.toThrow(`Run ${withDev} searched dev briefs, which were tuned on`);
    expect(await readPublishedRun(site)).toBeNull();
  });

  // The full funnels over T1 to T4, with checkers that fail everyone after waiting on gate, which
  // is told whose check of which brief it is. The test firm holds no one for T2 to T4, so they are
  // given an answer key here.
  const gatedFullFunnels = async (gate: (name: FullFunnelName, briefId: string | undefined) => Promise<void>) => {
    const voyage = voyageClient({ fetch: fakeVoyage().fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    await owner.insertInto("hidden.answer_key").values(["T2", "T3", "T4"].map((brief_id) => ({ brief_id, person_id: 2 }))).execute();
    const parse: QueryParser = async () => ({
      criteria: [{ kind: "structured", field: "industry", value: ["fintech"], mustHave: true }],
      call: { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 100, costUsd: 0.00025, latencyMs: 800, excludedMs: 2 },
    });
    const checker = (name: FullFunnelName, settings: CriteriaChecker["settings"]): CriteriaChecker => ({
      settings,
      check: async (query, criteria, records) => {
        if (query !== WARM_UP_QUERY) await gate(name, BRIEFS.find((brief) => brief.sentence === query)?.id);
        const checks = records.map((record) => ({
          personId: record.personId,
          outcome: "checked" as const,
          problem: null,
          results: criteria.map(() => ({ pass: false, quote: null, source: null, partId: null, unproven: false })),
        }));
        return { checks, calls: [], latencyMs: 1 };
      },
    });
    const checkers = {
      full_funnel_haiku: checker("full_funnel_haiku", CHECK_SETTINGS.haiku),
      full_funnel_sonnet: checker("full_funnel_sonnet", CHECK_SETTINGS.sonnet),
      full_funnel_deepseek: checker("full_funnel_deepseek", HIVE_CHECK_SETTINGS),
    };
    const briefs = BRIEFS.filter((brief) => ["T1", "T2", "T3", "T4"].includes(brief.id));
    return { connections: { owner, pipeline, voyage, parse, checkers, hidden: fixture }, briefs };
  };

  it("runs every other search first, one at a time, in turn, then DeepSeek's, 3 at once", async () => {
    const inFlight = { others: 0, deepseek: 0 };
    const most = { others: 0, deepseek: 0 };
    // At each DeepSeek check's start, how many of the others' searches were saved.
    const othersSaved: number[] = [];
    let threeStarted = () => {};
    const threeDeepseek = new Promise<void>((resolve) => (threeStarted = resolve));
    const { connections, briefs } = await gatedFullFunnels(async (name) => {
      const lane = name === "full_funnel_deepseek" ? "deepseek" : "others";
      inFlight[lane]++;
      most[lane] = Math.max(most[lane], inFlight[lane]);
      if (lane === "deepseek") {
        const saved = await owner.selectFrom("bench.result").select("brief_id").where("pipeline", "!=", "full_funnel_deepseek").execute();
        othersSaved.push(saved.length);
        if (inFlight.deepseek === 3) threeStarted();
        // Held until three are checking, and a little longer, so a fourth at once would show.
        await threeDeepseek;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      inFlight[lane]--;
    });
    const logged: string[] = [];
    const pipelines = ["full_funnel_haiku" as const, "full_funnel_sonnet" as const, "full_funnel_deepseek" as const];

    const runId = await runBenchmark(connections, { ...plan, briefs, pipelines, review: REVIEWS.fixed }, (line) => logged.push(line));

    expect(most).toEqual({ others: 1, deepseek: 3 });
    expect(othersSaved).toEqual([8, 8, 8, 8]);
    // The others keep each brief's turn: T1 starts with Haiku, T2 with Sonnet, T3 with DeepSeek, T4 with Haiku.
    const [haiku, sonnet, deepseek] = pipelines.map(pipelineLabel);
    const searched = logged.map((line) => line.split(":")[0] ?? "").filter((search) => /^T\d+ /.test(search));
    expect(searched.slice(0, 8)).toEqual([`T1 ${haiku}`, `T1 ${sonnet}`, `T2 ${sonnet}`, `T2 ${haiku}`, `T3 ${haiku}`, `T3 ${sonnet}`, `T4 ${haiku}`, `T4 ${sonnet}`]);
    expect(searched.slice(8).toSorted()).toEqual(["T1", "T2", "T3", "T4"].map((id) => `${id} ${deepseek}`));
    const run = await readRun(owner, runId);
    expect(run?.status).toBe("finished");
    expect(run?.settings.deepseekAtOnce).toBe(3);
    // Every checker failed everyone, so each full funnel saved the same scores, alone or 3 at once.
    const saved = (name: FullFunnelName) =>
      owner
        .selectFrom("bench.result")
        .select(["brief_id", "answer_key_size", "ranked_person_ids", "recall_at_100", "precision_at_10", "precision_at_30", "r_precision"])
        .where("run_id", "=", runId)
        .where("pipeline", "=", name)
        .orderBy("brief_id")
        .execute();
    expect((await saved("full_funnel_haiku")).map((row) => row.brief_id)).toEqual(["T1", "T2", "T3", "T4"]);
    expect(await saved("full_funnel_deepseek")).toEqual(await saved("full_funnel_haiku"));
    expect(await saved("full_funnel_sonnet")).toEqual(await saved("full_funnel_haiku"));
  });

  it.each([
    // Haiku's T2 search fails after its T1 search was saved, so DeepSeek's never start.
    { failing: "full_funnel_haiku" as const, briefId: "T2", savedBefore: ["T1 full_funnel_haiku"] },
    // DeepSeek's T1 search fails while T2 and T3 are in flight; they finish, and T4 never starts.
    {
      failing: "full_funnel_deepseek" as const,
      briefId: "T1",
      savedBefore: ["T1 full_funnel_haiku", "T2 full_funnel_haiku", "T3 full_funnel_haiku", "T4 full_funnel_haiku", "T2 full_funnel_deepseek", "T3 full_funnel_deepseek"],
    },
  ])("starts no new search once $failing fails on $briefId, marks the run failed, and carries on only what it did not save", async ({ failing, briefId, savedBefore }) => {
    let failed = () => {};
    const failure = new Promise<void>((resolve) => (failed = resolve));
    let stopping = true;
    const checked: string[] = [];
    const { connections, briefs } = await gatedFullFunnels(async (name, checking) => {
      checked.push(`${checking} ${name}`);
      if (!stopping) return;
      if (name === failing && checking === briefId) {
        failed();
        throw new Error("The check failed");
      }
      // DeepSeek's other searches check only once the failing one has failed, so it fails while they are in flight.
      if (failing === "full_funnel_deepseek" && name === "full_funnel_deepseek") await failure;
    });
    const twoPipelines = { ...plan, briefs, pipelines: ["full_funnel_haiku" as const, "full_funnel_deepseek" as const], review: REVIEWS.fixed };

    await expect(runBenchmark(connections, twoPipelines)).rejects.toThrow("The check failed");

    const [stopped] = await owner.selectFrom("bench.run").select(["id", "status"]).execute();
    const runId = stopped?.id ?? 0;
    expect(stopped?.status).toBe("failed");
    const saved = async () =>
      (await owner.selectFrom("bench.result").select(["brief_id", "pipeline"]).where("run_id", "=", runId).execute()).map((row) => `${row.brief_id} ${row.pipeline}`).toSorted();
    expect(await saved()).toEqual(savedBefore.toSorted());

    stopping = false;
    checked.length = 0;
    await resumeBenchmark(connections, runId, "abc123");

    expect((await readRun(owner, runId))?.status).toBe("finished");
    const all = briefs.flatMap((brief) => [`${brief.id} full_funnel_deepseek`, `${brief.id} full_funnel_haiku`]).toSorted();
    expect(await saved()).toEqual(all);
    expect(checked.toSorted()).toEqual(all.filter((search) => !savedBefore.includes(search)));
  });

  it("refuses, before spending anything, a test run whose Sonnet full funnel would review adaptively", async () => {
    const checker: CriteriaChecker = { settings: CHECK_SETTINGS.sonnet, check: async () => ({ checks: [], calls: [], latencyMs: 0 }) };
    const sonnetRun = { ...plan, pipelines: ["full_funnel_sonnet" as const], review: REVIEWS.adaptive };

    await expect(runBenchmark({ owner, pipeline, checkers: { full_funnel_sonnet: checker }, hidden: fixture }, sonnetRun)).rejects.toThrow(
      "A test run cannot review adaptively on Sonnet: leave full_funnel_sonnet out, and pnpm bench:complete adds it by batch, or use --review fixed",
    );
    expect(await owner.selectFrom("bench.run").select("id").execute()).toEqual([]);
  });
});
