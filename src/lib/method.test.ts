import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database, SiteDatabase } from "./db";
import { CHECK_DEPTH } from "./full-funnel";
import { loadMethodData, readMethodRun } from "./method";
import type { CriteriaTruth, SearchDetail } from "./search-detail";
import { openTestDatabases } from "./test-database";

// Two people checked on two criteria: person 1 passes both and both are true; person 2 passes the
// first, which is false, and fails the second, which is true.
const detail: SearchDetail = {
  criteria: [
    { kind: "structured", field: "level", value: ["VP"], mustHave: true },
    { kind: "semantic", field: "relocation", value: ["London"], mustHave: true },
  ],
  lanes: { structured: [1, 2], notes: [] },
  checked: [1, 2].map((personId) => ({
    personId,
    rank: personId,
    rerankScore: 0.5,
    outcome: "checked" as const,
    problem: null,
    results: [
      { pass: true, quote: "VP", source: { kind: "profile" as const }, partId: "profile", unproven: false },
      { pass: personId === 1, quote: null, source: null, partId: null, unproven: false },
    ],
    passesMustHaves: personId === 1,
  })),
};
const truth: CriteriaTruth = [
  { personId: 1, truth: [true, true] },
  { personId: 2, truth: [false, true] },
];

type Scores = { reviewed: number; recallAt100: number; precisionAt10: number; precisionAt30: number; rPrecision: number };
type Brief = { id: string; latencyMs: number; replays?: { fixed: Scores; adaptive: Scores } };

describe("what the Method page reads", () => {
  let owner: Kysely<Database>;
  let site: Kysely<SiteDatabase>;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ owner, site, close } = await openTestDatabases());
    // The column comes with the review-depth migration, which this database may not have yet.
    await sql`alter table bench.result add column if not exists recall_by_depth jsonb`.execute(owner);
  });
  afterEach(async () => {
    await close();
    vi.restoreAllMocks();
  });

  // A published run of the Haiku full funnel, with each brief's replays of both reviews if given.
  async function publishRun(briefs: Brief[], extra: Record<string, unknown> = {}): Promise<number> {
    const settings = {
      commit: "abc1234",
      firm: { seed: 1, people: 20_000 },
      depth: 100,
      pipelines: ["full_funnel_haiku"],
      briefs: briefs.map((brief) => ({ id: brief.id, set: brief.id.startsWith("T") ? "test" : "dev", family: 1, sentence: "a search" })),
      ...extra,
    };
    const run = await owner
      .insertInto("bench.run")
      .values({ settings: JSON.stringify(settings), status: "finished", finished_at: new Date(), published: true })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const brief of briefs) {
      await owner
        .insertInto("bench.result")
        .values({
          run_id: run.id,
          brief_id: brief.id,
          pipeline: "full_funnel_haiku",
          answer_key_size: 10,
          found_in_top_100: 5,
          recall_at_100: 0.5,
          precision_at_10: 0.5,
          precision_at_30: 0.25,
          latency_ms: brief.latencyMs,
          cost_usd: 0.02,
          ranked_person_ids: [],
          usage: "[]",
          detail: JSON.stringify(detail),
          criteria_truth: null,
        })
        .execute();
      if (brief.replays) {
        const replay = { points: [{ reviewed: 10, recall: 0.5 }, { reviewed: 500, recall: 1 }], ...brief.replays };
        await sql`update bench.result set recall_by_depth = ${JSON.stringify(replay)}::jsonb where run_id = ${run.id} and brief_id = ${brief.id}`.execute(owner);
      }
    }
    return run.id;
  }

  it("reads nothing before a run is published", async () => {
    expect(await readMethodRun(site)).toBeNull();
    expect(await loadMethodData(() => site)).toEqual({ run: null, judges: [], failed: false });
  });

  it("counts the criteria check's agreement over the first people of each brief, the same for both models", async () => {
    const id = await publishRun([{ id: "T1", latencyMs: 1_000 }]);
    // Haiku read one person past the first CHECK_DEPTH and got both criteria wrong on them.
    const [right, wrong] = detail.checked;
    if (!right || !wrong) throw new Error("The fixture checks two people");
    const haikuChecked = [...Array.from({ length: CHECK_DEPTH }, (_, i) => ({ ...right, personId: i + 1 })), { ...wrong, personId: CHECK_DEPTH + 1 }];
    const haikuTruth: CriteriaTruth = [
      ...Array.from({ length: CHECK_DEPTH }, (_, i) => ({ personId: i + 1, truth: [true, true] })),
      { personId: CHECK_DEPTH + 1, truth: [false, true] },
    ];
    await sql`update bench.result set detail = ${JSON.stringify({ ...detail, checked: haikuChecked })}::jsonb,
      criteria_truth = ${JSON.stringify(haikuTruth)}::jsonb where run_id = ${id}`.execute(owner);
    await owner
      .insertInto("bench.result")
      .values({
        run_id: id,
        brief_id: "T1",
        pipeline: "full_funnel_sonnet",
        answer_key_size: 10,
        found_in_top_100: 10,
        recall_at_100: 1,
        precision_at_10: 1,
        precision_at_30: 1,
        latency_ms: 1_000,
        cost_usd: 0.1,
        ranked_person_ids: [],
        usage: "[]",
        detail: JSON.stringify(detail),
        criteria_truth: JSON.stringify(truth),
      })
      .execute();
    const run = await readMethodRun(site);
    expect(run?.agreement).toEqual([
      { label: "Full funnel (Haiku)", agree: 2 * CHECK_DEPTH, scored: 2 * CHECK_DEPTH, falsePass: 0, falseFail: 0 },
      { label: "Full funnel (Sonnet)", agree: 2, scored: 4, falsePass: 1, falseFail: 1 },
    ]);
    expect(run?.reviews).toBeNull();
  });

  const replays = (fixed: number, adaptive: number, reviewed: number) => ({
    fixed: { reviewed: CHECK_DEPTH, recallAt100: fixed, precisionAt10: 0.5, precisionAt30: 0.25, rPrecision: fixed / 2 },
    adaptive: { reviewed, recallAt100: adaptive, precisionAt10: 0.8, precisionAt30: 0.4, rPrecision: adaptive / 2 },
  });

  it("compares fixed and adaptive review over the same verdicts, with adaptive latency only when measured live", async () => {
    await publishRun([
      { id: "T1", latencyMs: 10_000, replays: replays(0.5, 0.9, 120) },
      { id: "T2", latencyMs: 20_000, replays: replays(0.7, 1, 200) },
    ]);
    expect((await readMethodRun(site))?.reviews).toEqual({
      fixed: { recallAt100: 0.6, precisionAt10: 0.5, precisionAt30: 0.25, rPrecision: 0.3, reviewed: CHECK_DEPTH },
      adaptive: { recallAt100: 0.95, precisionAt10: 0.8, precisionAt30: 0.4, rPrecision: 0.475, reviewed: 160, medianLatencyMs: 15_000 },
      sweep: null,
    });

    await owner.updateTable("bench.run").set({ published: false }).execute();
    await publishRun([{ id: "T1", latencyMs: 10_000, replays: replays(0.5, 0.9, 120) }], {
      reviewSweep: { depth: 500, api: "batch", costUsd: 1.25 },
    });
    const reviews = (await readMethodRun(site))?.reviews;
    expect(reviews?.adaptive.medianLatencyMs).toBeNull();
    expect(reviews?.sweep).toEqual({ depth: 500, api: "batch", costUsd: 1.25 });
  });

  it("shows no comparison for a run without replays, and reports replays missing on some briefs as an error", async () => {
    await publishRun([{ id: "T1", latencyMs: 1_000 }]);
    expect((await readMethodRun(site))?.reviews).toBeNull();

    await owner.updateTable("bench.run").set({ published: false }).execute();
    await publishRun([{ id: "T1", latencyMs: 1_000, replays: replays(0.5, 0.9, 120) }, { id: "T2", latencyMs: 1_000 }]);
    await expect(readMethodRun(site)).rejects.toThrow("on only some of its 2 scored briefs");
  });

  it("logs a failure and says so, rather than taking the page down or reading it as no data", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await publishRun([{ id: "T1", latencyMs: 1_000 }], { batchPipelines: "not a list" });
    expect(await loadMethodData(() => site)).toEqual({ run: null, judges: [], failed: true });
    expect(await loadMethodData(() => {
      throw new Error("SITE_DATABASE_URL is not set");
    })).toEqual({ run: null, judges: [], failed: true });
    expect(logged).toHaveBeenCalledTimes(2);
  });
});
