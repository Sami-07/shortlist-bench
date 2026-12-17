import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { readPublishedRun, readRun, runBenchmark } from "./bench";
import { completeRun, planCompletion, planLines, reviewScores } from "./bench-complete";
import { planBenchmark } from "./bench-plan";
import { BRIEFS } from "./briefs";
import { CHECK_SETTINGS, type CriteriaChecker, type PersonCheck } from "./criteria-check";
import type { Database, PipelineDatabase, SiteDatabase } from "./db";
import { embedChunks } from "./embed";
import { writeFirm } from "./firm";
import { REVIEWS, reviewRanking } from "./full-funnel";
import type { QueryParser } from "./funnel-criteria";
import { HIVE_CHECK_SETTINGS } from "./judge-hive";
import { JUDGE_CHECK_CAVEATS, JUDGE_CHECK_MEANING, type StoredJudge } from "./judge-score";
import { NOTES_MODEL } from "./notes-hive";
import { anthropicCostUsd } from "./prices";
import { readRunExtras, shapeResults } from "./results";
import { SearchDetail } from "./search-detail";
import { BudgetExceededError, ProviderCall, usd } from "./spend";
import { openTestDatabases } from "../test-helpers/test-database";
import { fixture } from "../test-helpers/test-firm";
import { fakeVoyage } from "../test-helpers/test-voyage";
import { voyageClient } from "./voyage";

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("a review replayed over saved verdicts", () => {
  // Worked by hand. The funnel ordered people 1 to 120; the check passed 5 and 115; the answer key
  // is 2 and 115, so R is 2.
  const order = range(1, 120);
  const passes = new Set([5, 115]);
  const key = [2, 115];

  it("puts first only the people it read and passed, then everyone else in the funnel's order", () => {
    // Read 3 deep it passed nobody: 5 is past it, so the ranking is the funnel's order.
    expect(reviewRanking(order, passes, 3)).toEqual(order);
    // Read 100 deep it passed 5 only; 115, never read, stays 115th.
    expect(reviewRanking(order, passes, 100).slice(0, 6)).toEqual([5, 1, 2, 3, 4, 6]);
    expect(reviewRanking(order, passes, 100).indexOf(115)).toBe(114);
    // Read 120 deep it passed both.
    expect(reviewRanking(order, passes, 120).slice(0, 4)).toEqual([5, 115, 1, 2]);
  });

  it("scores each review as the run scores a search", () => {
    // 2 is in every top 10; 115 only once the review reads her. The top 2 holds 115 only at 120 deep.
    expect(reviewScores(reviewRanking(order, passes, 100), key, 100, Infinity, 0.25)).toEqual({ reviewed: 100, recallAt100: 0.5, precisionAt10: 0.1, precisionAt30: 1 / 30, rPrecision: 0, costUsd: 0.25 });
    expect(reviewScores(reviewRanking(order, passes, 120), key, 120, Infinity, null)).toEqual({ reviewed: 120, recallAt100: 1, precisionAt10: 0.2, precisionAt30: 2 / 30, rPrecision: 0.5, costUsd: null });
    // An answer key of 101 is past the stored top 100, but not past the whole order a full funnel keeps.
    expect(reviewScores(order, range(1, 101), 0, Infinity, null).rPrecision).toBe(1);
    expect(reviewScores(order, range(1, 101), 0, 100, null).rPrecision).toBeNull();
  });
});

type Verdict = "pass" | "fail" | "refused" | "cut_off" | "expired" | "missing";
const BatchBody = z.object({
  requests: z.array(z.object({ custom_id: z.string(), params: z.object({ model: z.string(), messages: z.array(z.object({ content: z.string() })) }) })),
});
type BatchRequest = z.infer<typeof BatchBody>["requests"][number];
const BATCHES = "https://api.anthropic.com/v1/messages/batches";
const usage = { input_tokens: 800, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 1200 };

// Stands in for the Message Batches API: each batch has ended by its first look, and answers each
// person as verdict said when it was made. A pass quotes the first line of the person's profile, as
// a real one must. While broken, every look at a batch fails, as when the job is stopped part way;
// a model it refuses has its batches refused when they are created, so none is made.
function fakeBatches(verdict: (model: string, personId: number) => Verdict) {
  const batches: { id: string; requests: BatchRequest[]; lines: unknown[] }[] = [];
  let broken = false;
  let refused: string | null = null;
  const message = (request: BatchRequest, pass: boolean, stopReason: string) => {
    const profile = /\[profile\][^\n]*\n([^\n]+)/.exec(request.params.messages[0]?.content ?? "")?.[1] ?? "";
    const checks = [{ criterion: 1, source: pass ? "profile" : "", quote: pass ? profile : "", pass }];
    return { content: [{ type: "text", text: JSON.stringify({ checks }) }], stop_reason: stopReason, usage };
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const counts = { processing: 0, succeeded: 0, errored: 0, canceled: 0, expired: 0 };
    if (init?.method === "POST") {
      const id = `msgbatch_${batches.length + 1}`;
      const { requests } = BatchBody.parse(JSON.parse(String(init.body)));
      if (requests.some((request) => request.params.model === refused)) return new Response("invalid request", { status: 400 });
      const lines = requests.flatMap((request) => {
        const answer = verdict(request.params.model, Number(request.custom_id.split("-").at(-1)));
        if (answer === "missing") return [];
        if (answer === "expired") return [{ custom_id: request.custom_id, result: { type: "expired" } }];
        // A refused or cut-off reply carries a passing verdict, which must still pass nothing.
        const stopReason = answer === "refused" ? "refusal" : answer === "cut_off" ? "max_tokens" : "end_turn";
        return [{ custom_id: request.custom_id, result: { type: "succeeded", message: message(request, answer !== "fail", stopReason) } }];
      });
      batches.push({ id, requests, lines });
      return Response.json({ id, processing_status: "in_progress", request_counts: counts, results_url: null });
    }
    if (broken) return new Response("overloaded", { status: 500 });
    const [, id, results] = /\/(msgbatch_\d+)(\/results)?$/.exec(url) ?? [];
    const batch = batches.find((known) => known.id === id);
    if (!batch) return new Response("not found", { status: 404 });
    if (!results) return Response.json({ id, processing_status: "ended", request_counts: counts, results_url: `${BATCHES}/${id}/results` });
    return new Response(batch.lines.map((line) => JSON.stringify(line)).join("\n"));
  };
  return {
    fetch,
    batches,
    setBroken: (to: boolean) => {
      broken = to;
    },
    setRefused: (model: string | null) => {
      refused = model;
    },
  };
}

describe("completing a run by the batch API", () => {
  let owner: Kysely<Database>;
  let pipeline: Kysely<PipelineDatabase>;
  let site: Kysely<SiteDatabase>;
  let close: () => Promise<void>;
  let folder: string;
  beforeEach(async () => {
    ({ owner, pipeline, site, close } = await openTestDatabases());
    await writeFirm(owner, fixture, BRIEFS);
    folder = await mkdtemp(join(tmpdir(), "complete-"));
  });
  afterEach(async () => {
    await close();
    await rm(folder, { recursive: true, force: true });
  });

  const job = (budgetUsd: number) => ({ name: "bench-complete", budgetUsd, log: () => {}, quiet: true });
  const options = (budgetUsd = 5, commit = "abc123", withoutSonnet = false) => ({ depth: 300, commit, folder, job: job(budgetUsd), withoutSonnet });
  const spend = () => owner.selectFrom("spend").select(["model", "settled_at"]).where("job", "=", "bench-complete").orderBy("model").orderBy("id").execute();
  const liveCall = { provider: "anthropic" as const, model: "claude-haiku-5-5", inputTokens: 3000, outputTokens: 400, cacheReadTokens: 2000, cacheWriteTokens: 0, costUsd: 0.0004, latencyMs: 2000, excludedMs: 0 };
  const haikuCall = anthropicCostUsd("claude-haiku-5-5", usage, "batch");
  const sonnetCall = anthropicCostUsd("claude-sonnet-5-5", usage, "batch");

  // The live step: T1 through the Haiku full funnel, or the one named, whose adaptive review here
  // stops at the first person it fails, and it fails everyone, each check costing call. Returns the
  // run, the funnel's order and the search's calls.
  const liveRun = async (call: ProviderCall = liveCall, name: "full_funnel_haiku" | "full_funnel_deepseek" = "full_funnel_haiku") => {
    const voyage = voyageClient({ fetch: fakeVoyage().fetch, apiKey: "k", ledger: owner, job: { name: "bench", budgetUsd: 1, log: () => {} }, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const parse: QueryParser = async () => ({
      criteria: [{ kind: "structured", field: "industry", value: ["fintech"], mustHave: true }],
      call: { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 100, costUsd: 0.00025, latencyMs: 800, excludedMs: 2 },
    });
    const checker: CriteriaChecker = {
      settings: name === "full_funnel_haiku" ? CHECK_SETTINGS.haiku : HIVE_CHECK_SETTINGS,
      check: async (_query, criteria, records, _onCheck, pages) => {
        const checks: PersonCheck[] = [];
        for (const record of records) {
          checks.push({ personId: record.personId, outcome: "checked", problem: null, results: criteria.map(() => ({ pass: false, quote: null, source: null, partId: null, unproven: false })) });
          if (pages && checks.length % pages.size === 0 && pages.done(checks)) break;
        }
        return { checks, calls: checks.map((check) => ({ ...call, personId: check.personId })), latencyMs: 1 };
      },
    };
    const runId = await runBenchmark(
      { owner, pipeline, voyage, parse, checkers: { [name]: checker }, hidden: fixture },
      { briefs: BRIEFS.filter((brief) => brief.id === "T1"), pipelines: [name], commit: "abc123", people: null, review: { pageSize: 1, emptyPages: 1, depth: 500 } },
    );
    const row = await owner.selectFrom("bench.result").select(["detail", "usage"]).where("run_id", "=", runId).executeTakeFirstOrThrow();
    const detail = SearchDetail.parse(row.detail);
    return { runId, order: detail.reachable ?? [], read: detail.checked.length, usage: ProviderCall.array().parse(row.usage) };
  };
  const complete = (runId: number, fetch: typeof globalThis.fetch, given = options()) =>
    completeRun({ owner, pipeline }, runId, { ...given, fetch, apiKey: "k", hidden: fixture, sleep: async () => {} });
  const asked = (api: ReturnType<typeof fakeBatches>, model: string) =>
    api.batches.flatMap((batch) => batch.requests.filter((request) => request.params.model === model).map((request) => request.custom_id));

  // What each judge of the stored judge check spent on the same 158 calls, both by batch.
  const storedJudge = (judge: "haiku" | "sonnet", costUsd: number): StoredJudge => {
    const rate = { count: 1, of: 1, value: 1, low: null, high: null };
    const split = { pairs: 1, noVerdict: 0, unprovenPasses: 0, accuracy: rate, falsePass: rate, falseFail: rate };
    return {
      judge,
      model: CHECK_SETTINGS[judge].model,
      settings: {},
      thinking: "adaptive",
      calls: 158,
      outcomes: { checked: 158, refused: 0, cut_off: 0, failed: 0 },
      costUsd,
      latencyMs: null,
      score: { ...split, nearMissesLetThrough: rate, byField: {}, byEvidence: {} },
      comparisons: {},
      meaning: JUDGE_CHECK_MEANING,
      caveats: JUDGE_CHECK_CAVEATS,
    };
  };

  it("checks Haiku past adaptive review and Sonnet on the first 50, sends again what got no answer, and saves only once all are answered", async () => {
    const { runId, order, read, usage: liveUsage } = await liveRun();
    // The fixture's pool for T1, in the funnel's order. Adaptive review read Lars Jensen (2) alone,
    // failed him and stopped before Mei Tanaka (3), T1's whole answer key.
    expect([order, read]).toEqual([[2, 3, 1, 4], 1]);
    // Haiku passes Mei Tanaka. Sonnet passes her too and is refused on Lars Jensen; its request for
    // Amara Okafor (1) expires and Rosa Silva (4) is left out, so those two are sent again.
    const sonnetVerdicts = new Map<number, Verdict>([[3, "pass"], [2, "refused"], [1, "expired"], [4, "missing"]]);
    const api = fakeBatches((model, personId) => (model === CHECK_SETTINGS.haiku.model ? (personId === 3 ? "pass" : "fail") : (sonnetVerdicts.get(personId) ?? "fail")));

    await expect(complete(runId, api.fetch)).rejects.toThrow("2 checks got no answer: they expired, errored or were left out of their batch. Run the same command again");
    expect(await owner.selectFrom("bench.result").select("pipeline").where("run_id", "=", runId).execute()).toEqual([{ pipeline: "full_funnel_haiku" }]);
    expect((await readRun(owner, runId))?.settings.reviewSweep).toBeUndefined();

    sonnetVerdicts.set(1, "cut_off").set(4, "fail");
    await complete(runId, api.fetch);

    expect(asked(api, CHECK_SETTINGS.haiku.model)).toEqual(["T1-3", "T1-1", "T1-4"]);
    expect(asked(api, CHECK_SETTINGS.sonnet.model)).toEqual(["T1-2", "T1-3", "T1-1", "T1-4", "T1-1", "T1-4"]);
    expect((await spend()).map((row) => row.model)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5", "claude-sonnet-5-5"]);

    // Fixed review read the first 50, the pool's 4, with the batch's verdicts past adaptive review's,
    // so Mei Tanaka comes first. Its cost is the live price of those 4 people's checks: Lars Jensen's
    // live call, and twice the batch price of the rest. Adaptive review's is the live row's.
    const retrieval = liveUsage.slice(0, 2).reduce((sum, call) => sum + call.costUsd, 0);
    const extras = await readRunExtras(site, runId);
    expect(extras.recallByDepth).toEqual([
      {
        briefId: "T1",
        pipeline: "full_funnel_haiku",
        recallByDepth: {
          points: [10, 20, 30, 50, 100, 150, 200, 250, 300].map((reviewed) => ({ reviewed, recall: 1 })),
          fixed: { reviewed: 4, recallAt100: 1, precisionAt10: 0.1, precisionAt30: 1 / 30, rPrecision: 1, costUsd: expect.closeTo(retrieval + liveCall.costUsd + 3 * 2 * haikuCall, 12) },
          adaptive: { reviewed: 1, recallAt100: 1, precisionAt10: 0.1, precisionAt30: 1 / 30, rPrecision: 0, costUsd: expect.closeTo(retrieval + liveCall.costUsd, 12) },
        },
      },
    ]);
    // The live row's own ranking stays adaptive review's.
    const haiku = await owner.selectFrom("bench.result").select("ranked_person_ids").where("run_id", "=", runId).where("pipeline", "=", "full_funnel_haiku").executeTakeFirstOrThrow();
    expect(haiku.ranked_person_ids).toEqual([2, 3, 1, 4]);

    // Sonnet's row: a fixed review of the first 50, its refused and cut-off checks kept as such and
    // passing nobody; the parse and embedding it reuses plus its 4 answered checks at batch price.
    const sonnet = await owner.selectFrom("bench.result").selectAll().where("run_id", "=", runId).where("pipeline", "=", "full_funnel_sonnet").executeTakeFirstOrThrow();
    expect(sonnet.ranked_person_ids).toEqual([3, 2, 1, 4]);
    expect(SearchDetail.parse(sonnet.detail).checked.map((person) => [person.personId, person.outcome, person.passesMustHaves, person.rank])).toEqual([
      [2, "refused", false, 2],
      [3, "checked", true, 1],
      [1, "cut_off", false, 3],
      [4, "checked", false, 4],
    ]);
    expect(sonnet).toMatchObject({ r_precision: 1, recall_at_100: 1 });
    expect(sonnet.cost_usd).toBeCloseTo(retrieval + 4 * sonnetCall, 12);

    const run = await readRun(owner, runId);
    expect(run?.settings).toMatchObject({
      commit: "abc123",
      pipelines: ["full_funnel_haiku", "full_funnel_sonnet"],
      batchPipelines: ["full_funnel_sonnet"],
      reviewSweep: { depth: 300, api: "batch", costUsd: expect.closeTo(3 * haikuCall, 12), commit: "abc123" },
      // Over the first 50 of each brief, the same people for both: Mei Tanaka truly works at a
      // fintech, Lars Jensen too, Amara Okafor (1) and Rosa Silva (4) not.
      modelAgreement: {
        full_funnel_haiku: { T1: { agree: 3, scored: 4, falsePass: 0, falseFail: 1 } },
        full_funnel_sonnet: { T1: { agree: 2, scored: 2, falsePass: 0, falseFail: 0 } },
      },
    });
    expect(run?.settings).not.toHaveProperty("modelComparison");
    // The raw replies stay on disk.
    expect(await readFile(join(folder, "sonnet-T1-1-1.jsonl"), "utf8")).toContain('"custom_id":"T1-3"');
    await expect(planCompletion({ owner, pipeline }, runId, options())).rejects.toThrow(`Run ${runId} is complete already`);

    // Sonnet's stored latency of 0 is no time: the Results page reads none for a batched pipeline.
    await owner.updateTable("bench.run").set({ published: true }).where("id", "=", runId).execute();
    const published = await readPublishedRun(site);
    if (!published) throw new Error("The run is published");
    const view = shapeResults(published, await readRunExtras(site, runId));
    expect(view.pipelines.find((row) => row.pipeline === "full_funnel_sonnet")).toMatchObject({ medianLatencyMs: null, p95LatencyMs: null });
  });

  it("picks up the batches it sent when run again after a stop, paying for none twice", async () => {
    const { runId } = await liveRun();
    const api = fakeBatches(() => "fail");
    api.setBroken(true);

    await expect(complete(runId, api.fetch)).rejects.toThrow("2 batches did not finish");
    expect(api.batches).toHaveLength(2);
    expect(await spend()).toEqual([
      { model: "claude-haiku-5-5", settled_at: null },
      { model: "claude-sonnet-5-5", settled_at: null },
    ]);
    expect((await planCompletion({ owner, pipeline }, runId, options())).batches.map((batch) => batch.state)).toEqual(["sent", "sent"]);

    api.setBroken(false);
    await complete(runId, api.fetch);

    expect(api.batches).toHaveLength(2);
    expect((await spend()).map((row) => row.settled_at)).toEqual([expect.any(Date), expect.any(Date)]);
    expect((await readRun(owner, runId))?.settings.reviewSweep?.depth).toBe(300);
  });

  it("collects the batches sent before a stop, freeing what they hold, before it checks the budget for the rest", async () => {
    const { runId } = await liveRun();
    const api = fakeBatches(() => "fail");
    const planned = await planCompletion({ owner, pipeline }, runId, options());
    const [haikuBatch, sonnetBatch] = planned.batches;
    if (!haikuBatch || !sonnetBatch?.expectedUsd) throw new Error("The plan has a Haiku batch and a Sonnet one");
    // Stopped after Haiku's batch was made and before Sonnet's was: Haiku's holds its most.
    api.setBroken(true);
    api.setRefused(CHECK_SETTINGS.sonnet.model);
    await expect(complete(runId, api.fetch)).rejects.toThrow("2 batches did not finish");
    api.setBroken(false);
    api.setRefused(null);
    // Enough for what Haiku's batch really costs and for Sonnet's, but not while Haiku's holds its most.
    const budget = 3 * haikuCall + sonnetBatch.expectedUsd + sonnetBatch.mostUsd + 0.000001;
    expect(budget - haikuBatch.mostUsd).toBeLessThan(sonnetBatch.expectedUsd + sonnetBatch.mostUsd);

    expect(planLines(await planCompletion({ owner, pipeline }, runId, options(budget)))).toContain(
      `  1 batches were sent before and hold ${usd(haikuBatch.mostUsd)} reserved: they are collected first, which frees it.`,
    );
    await complete(runId, api.fetch, options(budget));

    expect(api.batches).toHaveLength(2);
    expect((await readRun(owner, runId))?.settings.reviewSweep?.depth).toBe(300);
  });

  it("waits for a batch out to settle when the cap has room for only one at a time", async () => {
    // The live checks used the tokens the fake batches answer with, so each batch costs what is expected.
    const { runId } = await liveRun({ ...liveCall, inputTokens: 2000, cacheReadTokens: 1200, outputTokens: 200 });
    // A stored judge check where Sonnet cost what Haiku did, so Sonnet's batch is expected as cheap.
    await owner.insertInto("bench.judge_check").values([
      { judge: "haiku", result: JSON.stringify(storedJudge("haiku", 0.04)) },
      { judge: "sonnet", result: JSON.stringify(storedJudge("sonnet", 0.04)) },
    ]).execute();
    const api = fakeBatches(() => "fail");
    const [haikuBatch, sonnetBatch] = (await planCompletion({ owner, pipeline }, runId, options())).batches;
    if (!haikuBatch?.expectedUsd || !sonnetBatch?.expectedUsd) throw new Error("The plan has a Haiku batch and a Sonnet one");
    const room = haikuBatch.expectedUsd + sonnetBatch.expectedUsd + Math.max(haikuBatch.mostUsd, sonnetBatch.mostUsd) + 0.000001;
    expect(room).toBeLessThan(haikuBatch.mostUsd + sonnetBatch.mostUsd);
    await owner.insertInto("spend").values({ provider: "anthropic", job: "other", model: "claude-haiku-5-5", reserved_usd: 15 - room, cost_usd: 15 - room }).execute();

    await complete(runId, api.fetch);

    expect(api.batches).toHaveLength(2);
    expect((await readRun(owner, runId))?.settings.reviewSweep?.depth).toBe(300);
  });

  it("stops, rather than paying again, when the ledger holds batches the folder does not", async () => {
    const { runId } = await liveRun();
    const api = fakeBatches(() => "fail");
    api.setBroken(true);
    await expect(complete(runId, api.fetch)).rejects.toThrow("2 batches did not finish");
    await rm(folder, { recursive: true });
    api.setBroken(false);

    await expect(complete(runId, api.fetch)).rejects.toThrow(
      `The spend ledger holds 2 batches under job bench-complete, but ${folder} has 0: run this from the checkout that sent them`,
    );
    expect(api.batches).toHaveLength(2);
  });

  it("lets only one of two copies started together send the batches", async () => {
    const { runId } = await liveRun();
    const api = fakeBatches(() => "fail");
    // The copy that finds the lock taken is played by a connection whose lock query answers false.
    const takenElsewhere = owner.withPlugin({
      transformQuery: ({ node }) =>
        node.kind === "RawNode" && node.sqlFragments.join("").includes("pg_try_advisory_lock") ? sql`select false as locked`.toOperationNode() : node,
      transformResult: async ({ result }) => result,
    });
    const second = completeRun({ owner: takenElsewhere, pipeline }, runId, { ...options(), fetch: api.fetch, apiKey: "k", hidden: fixture, sleep: async () => {} });

    const [first, other] = await Promise.allSettled([complete(runId, api.fetch), second]);

    expect(first.status).toBe("fulfilled");
    expect(other).toMatchObject({ status: "rejected", reason: new Error("Another benchmark is running against this database: wait for it to end, then run this again") });
    expect(api.batches).toHaveLength(2);
    expect(await spend()).toHaveLength(2);
  });

  it("completes from a later commit while the checks send what the live review would have, and refuses once they would not", async () => {
    const { runId } = await liveRun();
    const api = fakeBatches(() => "fail");
    const profile = owner.updateTable("visible.chunk").where("person_id", "=", 3).where("kind", "=", "profile");
    await profile.set({ body: sql`body || ' Changed since the run.'` }).execute();

    await expect(complete(runId, api.fetch, options(5, "def456"))).rejects.toThrow(
      `The Haiku checks of T1 would not send what run ${runId}'s live review could have: the check's settings or prompt, or the records, have changed since. Check out the run's commit, abc123`,
    );
    expect(api.batches).toEqual([]);

    await profile.set({ body: sql`replace(body, ' Changed since the run.', '')` }).execute();
    await complete(runId, api.fetch, options(5, "def456"));
    expect((await readRun(owner, runId))?.settings).toMatchObject({ commit: "abc123", reviewSweep: { commit: "def456" } });
  });

  it("refuses, before sending anything, when the budget or Anthropic's cap cannot cover what it needs", async () => {
    const { runId } = await liveRun();
    const api = fakeBatches(() => "fail");
    const plan = await planCompletion({ owner, pipeline }, runId, options(0.001));
    expect(plan.problem).toMatch(/^The batches not sent yet need \$\d+\.\d{6}, but \$0\.001000 is left under job bench-complete's budget/);

    await expect(complete(runId, api.fetch, options(0.001))).rejects.toThrow(BudgetExceededError);

    // Enough budget, but the account's cap is almost spent by other jobs.
    await owner.insertInto("spend").values({ provider: "anthropic", job: "other", model: "claude-haiku-5-5", reserved_usd: 14.999, cost_usd: 14.999 }).execute();
    await expect(complete(runId, api.fetch)).rejects.toThrow(BudgetExceededError);

    expect(api.batches).toEqual([]);
    expect(await spend()).toEqual([]);
    expect((await readRun(owner, runId))?.settings.reviewSweep).toBeUndefined();
  });

  it("expects Sonnet's checks to cost what Sonnet spent against Haiku in the judge check, where it is stored", async () => {
    const { runId } = await liveRun();
    const haikuExpected = anthropicCostUsd("claude-haiku-5-5", { input_tokens: 1000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0, output_tokens: 400 }, "batch");
    const sonnetBatch = async () => (await planCompletion({ owner, pipeline }, runId, options())).batches.find((batch) => batch.model === "sonnet");

    // With no judge check stored, Sonnet's are at Haiku's tokens at Sonnet's price.
    const atHaikusTokens = anthropicCostUsd("claude-sonnet-5-5", { input_tokens: 1000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0, output_tokens: 400 }, "batch");
    expect((await sonnetBatch())?.expectedUsd).toBeCloseTo(4 * atHaikusTokens, 12);

    await owner.insertInto("bench.judge_check").values([
      { judge: "haiku", result: JSON.stringify(storedJudge("haiku", 0.04)) },
      { judge: "sonnet", result: JSON.stringify(storedJudge("sonnet", 0.32)) },
    ]).execute();
    const plan = await planCompletion({ owner, pipeline }, runId, options());
    expect((await sonnetBatch())?.expectedUsd).toBeCloseTo(4 * 8 * haikuExpected, 12);
    expect(plan.sonnetSource).toBe("8.0 times Haiku's, as in the stored judge check, where both checked the same 158 calls by batch");
  });

  it("expects Sonnet's checks at the dearer of the judge check and its own checks in completed runs", async () => {
    const completed = await liveRun();
    const { runId } = await liveRun();
    // In the judge check Sonnet cost what Haiku did; its own checks by batch cost sonnetCall each.
    await owner.insertInto("bench.judge_check").values([
      { judge: "haiku", result: JSON.stringify(storedJudge("haiku", 0.04)) },
      { judge: "sonnet", result: JSON.stringify(storedJudge("sonnet", 0.04)) },
    ]).execute();
    await complete(completed.runId, fakeBatches(() => "fail").fetch);

    const plan = await planCompletion({ owner, pipeline }, runId, options());

    expect(plan.batches.find((batch) => batch.model === "sonnet")?.expectedUsd).toBeCloseTo(4 * sonnetCall, 12);
    expect(plan.sonnetSource).toBe(`the dearer of two stored sources, ${usd(sonnetCall)} a check, as Sonnet's 4 full funnel checks by batch in stored runs cost`);
  });

  it("plans a test run and its second step before any of it is paid for, in totals only", async () => {
    const { usage: liveUsage } = await liveRun();
    const voyageCost = liveUsage[1]?.costUsd ?? 0;
    const sonnetPerCheck = (anthropicCostUsd("claude-sonnet-5-5", { input_tokens: 1000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0, output_tokens: 400 }, "batch") /
      anthropicCostUsd("claude-haiku-5-5", { input_tokens: 1000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0, output_tokens: 400 }, "batch")) * liveCall.costUsd / 2;

    const toPlan = { briefs: BRIEFS.filter((brief) => brief.id === "T1"), pipelines: ["full_funnel_haiku" as const], review: REVIEWS.adaptive, depth: 300 };
    const lines = await planBenchmark(owner, { ...toPlan, withoutSonnet: false });

    // One brief and one warm-up search; adaptive review expected to read 189 and at most 1,000, and
    // the warm-up one person; the sweep from 189 down to 300 at half the live price.
    const stepOne = { expected: 2 * 0.00025 + 190 * liveCall.costUsd, most: 2 * 0.00025 + 1001 * liveCall.costUsd };
    expect(lines).toEqual([
      "A run of 1 briefs through full_funnel_haiku, reviewing adaptively, from 1 stored searches. At most: each search and check as dear as the dearest stored.",
      "  Step one, live:",
      `    Voyage, for searches and query embeddings: expected ${usd(2 * voyageCost)}, at most ${usd(2 * voyageCost)}`,
      `    Parsing the briefs on Anthropic: expected ${usd(0.0005)}, at most ${usd(0.0005)}`,
      `    Checks, 189 people a brief expected, as adaptive review read on the dev briefs, 1000 at most: expected ${usd(190 * liveCall.costUsd)}, at most ${usd(1001 * liveCall.costUsd)}`,
      "  Step two, pnpm bench:complete, by batch at half price:",
      `    Haiku, from where adaptive review stopped down to 300 a brief: expected ${usd((111 * liveCall.costUsd) / 2)}, at most ${usd((300 * liveCall.costUsd) / 2)}`,
      `    Sonnet, the first 50 people of each brief, at Haiku's tokens at Sonnet's price, likely low, as nothing Sonnet spent by batch is stored: expected ${usd(50 * sonnetPerCheck)}, at most ${usd(50 * sonnetPerCheck)}`,
      `  Anthropic: ${usd(15)} left under its cap of ${usd(15)}. Step one should spend expected ${usd(stepOne.expected)}, at most ${usd(stepOne.most)} of it.`,
      `  Step two needs ${usd((111 * liveCall.costUsd) / 2 + 50 * sonnetPerCheck + 50 * sonnetPerCheck)}, its expected cost and room to reserve one part of 50 at its most: after step one's expected cost it fits; after its most it fits.`,
      "  Every brief's answer key holds 100 people or fewer: yes.",
    ]);

    // Without Sonnet, step two is the sweep alone.
    const without = await planBenchmark(owner, { ...toPlan, withoutSonnet: true });
    expect(without[7]).toBe("    Sonnet: left out by --without-sonnet; it is in none of the test plan's comparisons");
    expect(without[9]).toBe(
      `  Step two needs ${usd((111 * liveCall.costUsd) / 2 + (50 * liveCall.costUsd) / 2)}, its expected cost and room to reserve one part of 50 at its most: after step one's expected cost it fits; after its most it fits.`,
    );
  });

  it("projects DeepSeek's checks from the judge check, or from its own stored checks, and what is left under its cap", async () => {
    // The live Haiku run stores the funnel's retrieval to expect from, and none of DeepSeek's checks.
    await liveRun();
    const toPlan = { briefs: BRIEFS.filter((brief) => brief.id === "T1"), pipelines: ["full_funnel_deepseek" as const], review: REVIEWS.adaptive, depth: 300, withoutSonnet: true };
    await expect(planBenchmark(owner, toPlan)).rejects.toThrow("Neither a finished run nor the judge check has stored a DeepSeek check to expect from");
    const judged = { ...storedJudge("haiku", 0.079), judge: "deepseek" as const, model: NOTES_MODEL, latencyMs: { median: 5800, p90: 15200 } };
    await owner.insertInto("bench.judge_check").values({ judge: "deepseek", result: JSON.stringify(judged) }).execute();
    await owner.insertInto("spend").values({ provider: "deepseek", job: "notes", model: NOTES_MODEL, reserved_usd: 1.5, cost_usd: 1.5 }).execute();

    // One brief and the warm-up: 189 people expected and 1,000 at most, and the warm-up's one person.
    const fromJudge = await planBenchmark(owner, toPlan);
    const perCall = 0.079 / 158;
    expect(fromJudge.slice(4)).toEqual([
      `    DeepSeek's checks on Hive, 189 people a brief expected, as adaptive review read on the dev briefs, 1000 at most, ${usd(perCall)} a check, the mean of the stored judge check's 158 DeepSeek calls, which keeps no single call's cost: expected ${usd(190 * perCall)}, the most unknown`,
      `  Anthropic: ${usd(15)} left under its cap of ${usd(15)}. The run should spend expected ${usd(2 * 0.00025)}, at most ${usd(2 * 0.00025)} of it, and has no second step.`,
      `  DeepSeek: ${usd(28.5)} left under its cap of ${usd(30)}. The run should spend expected ${usd(190 * perCall)} of it: its expected cost fits; its most is unknown.`,
      "  Every brief's answer key holds 100 people or fewer: yes.",
    ]);

    await liveRun({ ...liveCall, provider: "deepseek", model: NOTES_MODEL, costUsd: 0.0006 }, "full_funnel_deepseek");
    const fromRuns = await planBenchmark(owner, toPlan);
    expect(fromRuns[4]).toBe(
      `    DeepSeek's checks on Hive, 189 people a brief expected, as adaptive review read on the dev briefs, 1000 at most, ${usd(0.0006)} a check, the mean of 1 DeepSeek checks in stored runs: expected ${usd(190 * 0.0006)}, at most ${usd(1001 * 0.0006)}`,
    );
  });

  it("completes without Sonnet when told to, and records the choice", async () => {
    const { runId } = await liveRun();
    const api = fakeBatches((_model, personId) => (personId === 3 ? "pass" : "fail"));

    expect(planLines(await planCompletion({ owner, pipeline }, runId, options(5, "abc123", true)))).toContain(
      "  Sonnet: left out by --without-sonnet; it is in none of the test plan's comparisons",
    );
    await complete(runId, api.fetch, options(5, "abc123", true));

    expect(asked(api, CHECK_SETTINGS.sonnet.model)).toEqual([]);
    expect(await owner.selectFrom("bench.result").select("pipeline").where("run_id", "=", runId).execute()).toEqual([{ pipeline: "full_funnel_haiku" }]);
    const settings = (await readRun(owner, runId))?.settings;
    expect(settings).toMatchObject({ pipelines: ["full_funnel_haiku"], batchPipelines: [], sonnetLeftOut: true, reviewSweep: { depth: 300 } });
    expect(Object.keys(settings?.modelAgreement ?? {})).toEqual(["full_funnel_haiku"]);
  });

  it("will not leave Sonnet out of a completion begun with it once Sonnet's batches are sent", async () => {
    const other = await liveRun();
    const broken = fakeBatches(() => "fail");
    broken.setBroken(true);
    await expect(complete(other.runId, broken.fetch)).rejects.toThrow("2 batches did not finish");
    broken.setBroken(false);
    await expect(complete(other.runId, broken.fetch, options(5, "abc123", true))).rejects.toThrow(
      `Run ${other.runId}'s completion has sent Sonnet's batches already: carry it on with Sonnet`,
    );
    expect(broken.batches).toHaveLength(2);
  });
});
