import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database, SiteDatabase } from "./db";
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

const SWEEP = { depth: 500, api: "batch", costUsd: 1.25 };
type Replay = { reviewed: number; recallAt100: number; precisionAt10: number; precisionAt30: number } | null;
type Brief = { id: string; recall: number; latencyMs: number; adaptive?: Replay };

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

  // A published run of the Haiku full funnel, 50 people checked on each brief.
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
          found_in_top_100: brief.recall * 10,
          recall_at_100: brief.recall,
          precision_at_10: 0.5,
          precision_at_30: 0.25,
          latency_ms: brief.latencyMs,
          cost_usd: 0.02,
          ranked_person_ids: [],
          usage: "[]",
          detail: JSON.stringify({ ...detail, checked: Array.from({ length: 50 }, (_, j) => ({ ...detail.checked[0], personId: j + 1 })) }),
          criteria_truth: null,
        })
        .execute();
      if (brief.adaptive !== undefined) {
        const replay = { points: [{ reviewed: 10, recall: 0.5 }, { reviewed: 500, recall: 1 }], adaptiveReviewed: brief.adaptive?.reviewed ?? null, adaptive: brief.adaptive };
        await sql`update bench.result set recall_by_depth = ${JSON.stringify(replay)}::jsonb where run_id = ${run.id} and brief_id = ${brief.id}`.execute(owner);
      }
    }
    return run.id;
  }

  it("reads nothing before a run is published", async () => {
    expect(await readMethodRun(site)).toBeNull();
    expect(await loadMethodData(() => site)).toEqual({ run: null, judges: [], failed: false });
  });

  it("counts the criteria check's agreement with the hidden facts over the published run's scored briefs", async () => {
    const id = await publishRun([{ id: "T1", recall: 1, latencyMs: 1_000 }]);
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
    expect(run?.agreement).toEqual([{ label: "Full funnel (Sonnet)", agree: 2, scored: 4, falsePass: 1, falseFail: 1 }]);
    expect(run?.reviews).toBeNull();
  });

  it("compares fixed and adaptive review within the published run once it saved a sweep", async () => {
    await publishRun(
      [
        { id: "T1", recall: 0.5, latencyMs: 10_000, adaptive: { reviewed: 120, recallAt100: 0.9, precisionAt10: 0.6, precisionAt30: 0.3 } },
        { id: "T2", recall: 0.7, latencyMs: 20_000, adaptive: { reviewed: 200, recallAt100: 1, precisionAt10: 0.8, precisionAt30: 0.5 } },
      ],
      { reviewSweep: SWEEP },
    );
    expect((await readMethodRun(site))?.reviews).toEqual({
      fixed: { recallAt100: 0.6, precisionAt10: 0.5, precisionAt30: 0.25, reviewed: 50, medianLatencyMs: 15_000, costUsd: 0.02 },
      adaptive: { recallAt100: 0.95, precisionAt10: 0.7, precisionAt30: 0.4, reviewed: 160 },
      sweep: { depth: 500, costUsd: 1.25 },
    });
  });

  it("shows no comparison for a run without a sweep, and reports a sweep with a brief missing its replay as an error", async () => {
    await publishRun([{ id: "T1", recall: 0.5, latencyMs: 1_000, adaptive: null }]);
    expect((await readMethodRun(site))?.reviews).toBeNull();

    await owner.updateTable("bench.run").set({ published: false }).execute();
    await publishRun([{ id: "T1", recall: 0.5, latencyMs: 1_000, adaptive: null }], { reviewSweep: SWEEP });
    await expect(readMethodRun(site)).rejects.toThrow("lacks the adaptive replay");
  });

  it("logs a failure and says so, rather than taking the page down or reading it as no data", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await publishRun([{ id: "T1", recall: 0.5, latencyMs: 1_000 }], { batchPipelines: "not a list" });
    expect(await loadMethodData(() => site)).toEqual({ run: null, judges: [], failed: true });
    expect(await loadMethodData(() => {
      throw new Error("SITE_DATABASE_URL is not set");
    })).toEqual({ run: null, judges: [], failed: true });
    expect(logged).toHaveBeenCalledTimes(2);
  });
});
