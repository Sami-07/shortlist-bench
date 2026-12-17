import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database, SiteDatabase } from "./db";
import { REVIEWS } from "./full-funnel";
import { loadMethodData, readMethodRun } from "./method";
import type { CriteriaTruth, SearchDetail } from "./search-detail";
import { openTestDatabases } from "../test-helpers/test-database";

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

type Brief = { id: string; latencyMs: number };

describe("what the Method page reads", () => {
  let owner: Kysely<Database>;
  let site: Kysely<SiteDatabase>;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ owner, site, close } = await openTestDatabases());
  });
  afterEach(async () => {
    await close();
    vi.restoreAllMocks();
  });

  // A published run of the Haiku full funnel.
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
    }
    return run.id;
  }

  it("reads nothing before a run is published", async () => {
    expect(await readMethodRun(site)).toBeNull();
    expect(await loadMethodData(() => site)).toEqual({ run: null, judges: [], failed: false });
  });

  it("counts the criteria check's agreement over the first people of each brief, the same for both models", async () => {
    const id = await publishRun([{ id: "T1", latencyMs: 1_000 }]);
    // Haiku read one person past the fixed review and got both criteria wrong on them.
    const [right, wrong] = detail.checked;
    if (!right || !wrong) throw new Error("The fixture checks two people");
    const haikuChecked = [...Array.from({ length: REVIEWS.fixed.depth }, (_, i) => ({ ...right, personId: i + 1 })), { ...wrong, personId: REVIEWS.fixed.depth + 1 }];
    const haikuTruth: CriteriaTruth = [
      ...Array.from({ length: REVIEWS.fixed.depth }, (_, i) => ({ personId: i + 1, truth: [true, true] })),
      { personId: REVIEWS.fixed.depth + 1, truth: [false, true] },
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
      { label: "Criteria search + AI check (Claude Haiku)", agree: 2 * REVIEWS.fixed.depth, scored: 2 * REVIEWS.fixed.depth, falsePass: 0, falseFail: 0 },
      { label: "Criteria search + AI check (Claude Sonnet)", agree: 2, scored: 4, falsePass: 1, falseFail: 1 },
    ]);
  });

  it("counts the agreement saved when the run was completed by batch, on its scored briefs only", async () => {
    // T1's row checked nobody: the batch read its first people after adaptive review stopped.
    const counts = (agree: number) => ({ agree, scored: 10, falsePass: 10 - agree, falseFail: 0 });
    const modelAgreement = {
      full_funnel_sonnet: { T1: counts(9), T2: counts(8), D1: counts(0) },
      full_funnel_haiku: { T1: counts(7), T2: counts(6), D1: counts(0) },
    };
    const id = await publishRun([{ id: "T1", latencyMs: 1_000 }, { id: "T2", latencyMs: 1_000 }, { id: "D1", latencyMs: 1_000 }], { modelAgreement });
    await sql`update bench.result set detail = ${JSON.stringify({ ...detail, checked: [] })}::jsonb, criteria_truth = '[]'::jsonb where run_id = ${id}`.execute(owner);
    expect((await readMethodRun(site))?.agreement).toEqual([
      { label: "Criteria search + AI check (Claude Haiku)", agree: 13, scored: 20, falsePass: 7, falseFail: 0 },
      { label: "Criteria search + AI check (Claude Sonnet)", agree: 17, scored: 20, falsePass: 3, falseFail: 0 },
    ]);

    await owner.updateTable("bench.run").set({ published: false }).execute();
    await publishRun([{ id: "T1", latencyMs: 1_000 }, { id: "T2", latencyMs: 1_000 }], { modelAgreement: { full_funnel_haiku: { T1: counts(7) } } });
    await expect(readMethodRun(site)).rejects.toThrow("saved Criteria search + AI check (Claude Haiku)'s agreement without brief T2");
  });

  it("adds the DeepSeek full funnel's own checks beside the agreement the batch saved", async () => {
    const counts = { agree: 9, scored: 10, falsePass: 1, falseFail: 0 };
    const id = await publishRun([{ id: "T1", latencyMs: 1_000 }], {
      pipelines: ["full_funnel_haiku", "full_funnel_deepseek"],
      modelAgreement: { full_funnel_haiku: { T1: counts } },
    });
    await owner
      .insertInto("bench.result")
      .values({
        run_id: id,
        brief_id: "T1",
        pipeline: "full_funnel_deepseek",
        answer_key_size: 10,
        found_in_top_100: 5,
        recall_at_100: 0.5,
        precision_at_10: 0.5,
        precision_at_30: 0.25,
        latency_ms: 1_000,
        cost_usd: 0.02,
        ranked_person_ids: [],
        usage: "[]",
        detail: JSON.stringify(detail),
        criteria_truth: JSON.stringify(truth),
      })
      .execute();
    expect((await readMethodRun(site))?.agreement).toEqual([
      { label: "Criteria search + AI check (Claude Haiku)", ...counts },
      { label: "Criteria search + AI check (DeepSeek)", agree: 2, scored: 4, falsePass: 1, falseFail: 1 },
    ]);
  });

  it("logs a failure and says so, rather than taking the page down or reading it as no data", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await publishRun([{ id: "T1", latencyMs: 1_000 }], { modelAgreement: "not a record" });
    expect(await loadMethodData(() => site)).toEqual({ run: null, judges: [], failed: true });
    expect(await loadMethodData(() => {
      throw new Error("SITE_DATABASE_URL is not set");
    })).toEqual({ run: null, judges: [], failed: true });
    expect(logged).toHaveBeenCalledTimes(2);
  });
});
