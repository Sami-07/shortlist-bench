import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database, SiteDatabase } from "./db";
import { readJudges, readMethodRun, type Review } from "./method";
import type { CriteriaTruth, SearchDetail } from "./search-detail";
import { openTestDatabases } from "./test-database";

const FIXED: Review = { pageSize: 50, emptyPages: 1, depth: 50 };
const ADAPTIVE: Review = { pageSize: 10, emptyPages: 3, depth: 500 };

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

type RunPlan = { review?: Review; commit?: string; data?: string | null; published?: boolean; briefs?: string[]; batch?: string[] };

describe("what the Method page reads", () => {
  let owner: Kysely<Database>;
  let site: Kysely<SiteDatabase>;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ owner, site, close } = await openTestDatabases());
  });
  afterEach(async () => {
    await close();
  });

  // A finished run of the Haiku full funnel; each brief's recall and people reviewed are given.
  async function saveRun(plan: RunPlan, scores: { recall: number; reviewed: number; latencyMs: number }[]): Promise<number> {
    const briefs = plan.briefs ?? scores.map((_, i) => `T${i + 1}`);
    const settings = {
      commit: plan.commit ?? "abc1234",
      firm: { seed: 1, people: 20_000 },
      depth: 100,
      pipelines: ["full_funnel_haiku"],
      briefs: briefs.map((id) => ({ id, set: id.startsWith("T") ? "test" : "dev", family: 1, sentence: "a search" })),
      ...(plan.review ? { criteriaCheck: { ...plan.review, pipelines: {} } } : {}),
      batchPipelines: plan.batch ?? [],
      data: plan.data === undefined ? "hash" : plan.data,
    };
    const run = await owner
      .insertInto("bench.run")
      .values({ settings: JSON.stringify(settings), status: "finished", finished_at: new Date() })
      .returning("id")
      .executeTakeFirstOrThrow();
    await owner
      .insertInto("bench.result")
      .values(
        scores.map((score, i) => ({
          run_id: run.id,
          brief_id: briefs[i] ?? "T1",
          pipeline: "full_funnel_haiku",
          answer_key_size: 10,
          found_in_top_100: score.recall * 10,
          recall_at_100: score.recall,
          precision_at_10: 0.5,
          precision_at_30: 0.25,
          latency_ms: score.latencyMs,
          cost_usd: 0.02,
          ranked_person_ids: [],
          usage: "[]",
          detail: JSON.stringify({ ...detail, checked: Array.from({ length: score.reviewed }, (_, j) => ({ ...detail.checked[0], personId: j + 1 })) }),
          criteria_truth: null,
        })),
      )
      .execute();
    if (plan.published) await owner.updateTable("bench.run").set({ published: true }).where("id", "=", run.id).execute();
    return run.id;
  }

  it("reads nothing before a run is published or the judge check is stored", async () => {
    expect(await readMethodRun(site)).toBeNull();
    expect(await readJudges(site)).toBeNull();
  });

  it("counts the criteria check's agreement with the hidden facts over the published run's scored briefs", async () => {
    const id = await saveRun({ published: true, briefs: ["T1"] }, [{ recall: 1, reviewed: 0, latencyMs: 1_000 }]);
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

  it("compares the fixed and adaptive review only between runs of the same commit and data, on the same test briefs", async () => {
    const scores = [
      { recall: 0.5, reviewed: 50, latencyMs: 10_000 },
      { recall: 0.7, reviewed: 50, latencyMs: 20_000 },
    ];
    await saveRun({ review: FIXED, published: true }, scores);
    await saveRun({ review: ADAPTIVE, commit: "other" }, scores);
    expect((await readMethodRun(site))?.reviews).toBeNull();

    const adaptive = await saveRun({ review: ADAPTIVE, batch: ["full_funnel_haiku"] }, [
      { recall: 0.9, reviewed: 120, latencyMs: 1 },
      { recall: 1, reviewed: 200, latencyMs: 1 },
    ]);
    const reviews = (await readMethodRun(site))?.reviews;
    expect(reviews?.map((review) => [review.review, review.recallAt100, review.reviewed, review.medianLatencyMs])).toEqual([
      [FIXED, 0.6, 50, 15_000],
      [ADAPTIVE, 0.95, 160, null],
    ]);
    expect(reviews?.[1].runId).toBe(adaptive);
  });

  it("shows no comparison when the other run scored other briefs, or the published run has no test briefs", async () => {
    const one = [{ recall: 0.5, reviewed: 50, latencyMs: 1_000 }];
    await saveRun({ review: FIXED, published: true, briefs: ["T1"] }, one);
    await saveRun({ review: ADAPTIVE, briefs: ["T2"] }, one);
    expect((await readMethodRun(site))?.reviews).toBeNull();

    await owner.updateTable("bench.run").set({ published: false }).execute();
    await saveRun({ review: FIXED, published: true, briefs: ["D1"] }, one);
    await saveRun({ review: ADAPTIVE, briefs: ["D1"] }, one);
    expect(await readMethodRun(site)).toMatchObject({ set: "dev", reviews: null });
  });

  it("reads each stored judge once the judge check's table holds them", async () => {
    await sql`create table bench.judge_check (judge text primary key, result jsonb not null)`.execute(owner);
    await sql`grant select on bench.judge_check to bench_site`.execute(owner);
    expect(await readJudges(site)).toBeNull();

    const rate = { count: 9, of: 10, value: 0.9, low: 0.6, high: 0.98 };
    const judge = {
      judge: "haiku",
      model: "claude-haiku-5-5",
      settings: {},
      thinking: "adaptive thinking at medium effort",
      latencyMs: null,
      score: { pairs: 10, accuracy: rate, falsePass: rate, falseFail: rate, byField: {} },
      meaning: "Measured only on records that hold the answer.",
      caveats: ["The prompt may favour Haiku."],
    };
    await sql`insert into bench.judge_check values ('haiku', ${JSON.stringify(judge)}::jsonb)`.execute(owner);
    expect(await readJudges(site)).toEqual([
      {
        judge: "haiku",
        model: "claude-haiku-5-5",
        thinking: "adaptive thinking at medium effort",
        latencyMs: null,
        score: { pairs: 10, accuracy: rate, falsePass: rate, falseFail: rate },
        meaning: "Measured only on records that hold the answer.",
        caveats: ["The prompt may favour Haiku."],
      },
    ]);
  });
});
