import type { Kysely } from "kysely";
import { z } from "zod";
import { factAgreement } from "./criteria-truth";
import type { SiteDatabase } from "./db";
import { readJudgeChecks, type StoredJudge } from "./judge-score";
import { REVIEWS } from "./full-funnel";
import { pipelineLabel } from "./pipelines";
import { ModelAgreement, type Agreement } from "./results";
import { CriteriaTruth, SearchDetail } from "./search-detail";

// What the Method page reads from the database, through the site's login: the criteria check's
// agreement with the hidden facts in the published run, and the stored LLM evals (the judge check).
// Each is null or empty until its data exists, and the page then leaves its section out.

export type CheckAgreement = { label: string; agree: number; scored: number; falsePass: number; falseFail: number };

export type MethodRun = {
  runId: number;
  set: "test" | "dev";
  briefs: number;
  agreement: CheckAgreement[];
};

export type MethodData = { run: MethodRun | null; judges: StoredJudge[]; failed: boolean };

const RunSettings = z.object({
  briefs: z.array(z.object({ id: z.string(), set: z.enum(["dev", "test"]) })),
  modelAgreement: ModelAgreement.optional(),
});

// Most of the Method page is fixed text, so a failure here is logged and reported rather than
// thrown: the page then says the stored results could not be loaded.
export async function loadMethodData(site: () => Kysely<SiteDatabase>): Promise<MethodData> {
  try {
    const database = site();
    const [run, judges] = await Promise.all([readMethodRun(database), readJudgeChecks(database)]);
    return { run, judges, failed: false };
  } catch (error) {
    console.error("The Method page could not load its stored results:", error);
    return { run: null, judges: [], failed: true };
  }
}

export async function readMethodRun(site: Kysely<SiteDatabase>): Promise<MethodRun | null> {
  const published = await site.selectFrom("bench.run").select(["id", "settings"]).where("published", "=", true).executeTakeFirst();
  if (!published) return null;
  const settings = RunSettings.parse(published.settings);
  // Scored as the Results page scores a run: its test briefs, or its dev briefs when it has none.
  const set = settings.briefs.some((brief) => brief.set === "test") ? "test" : "dev";
  const scored = settings.briefs.filter((brief) => brief.set === set).map((brief) => brief.id);

  // Over the first people of each brief. Sonnet checked Haiku's order, so those two read the same
  // people; DeepSeek parsed and retrieved on its own, so it read the first of its own order.
  const totals = new Map<string, CheckAgreement>();
  const add = (pipeline: string, counts: Agreement) => {
    const total = totals.get(pipeline) ?? { label: pipelineLabel(pipeline), agree: 0, scored: 0, falsePass: 0, falseFail: 0 };
    total.agree += counts.agree;
    total.scored += counts.scored;
    total.falsePass += counts.falsePass;
    total.falseFail += counts.falseFail;
    totals.set(pipeline, total);
  };
  // Saved when the run was completed by batch, with the people the batch checked past where
  // adaptive review stopped. It holds Haiku and Sonnet only.
  const saved = settings.modelAgreement ?? {};
  for (const [pipeline, byBrief] of Object.entries(saved).toSorted(([a], [b]) => a.localeCompare(b))) {
    for (const id of scored) {
      const counts = byBrief[id];
      if (!counts) throw new Error(`Run ${published.id} saved ${pipelineLabel(pipeline)}'s agreement without brief ${id}`);
      add(pipeline, counts);
    }
  }
  // Every other full funnel, such as DeepSeek's, and every one in a run saved before then, from
  // each search's own checks.
  const judged = scored.length === 0 ? [] : await site
    .selectFrom("bench.result")
    .select(["pipeline", "detail", "criteria_truth"])
    .where("run_id", "=", published.id)
    .where("brief_id", "in", scored)
    .where("criteria_truth", "is not", null)
    .orderBy("pipeline")
    .execute();
  for (const row of judged) {
    if (Object.hasOwn(saved, row.pipeline)) continue;
    const detail = SearchDetail.parse(row.detail);
    const firstChecked = { ...detail, checked: detail.checked.slice(0, REVIEWS.fixed.depth) };
    for (const field of factAgreement(firstChecked, CriteriaTruth.parse(row.criteria_truth))) add(row.pipeline, field);
  }

  return {
    runId: published.id,
    set,
    briefs: scored.length,
    agreement: [...totals.values()].filter((total) => total.scored > 0),
  };
}
