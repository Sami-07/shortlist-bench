import type { PublishedRun } from "./bench";
import { MISS_REASONS, type Miss, type MissReason } from "./misses";
import { pipelineLabel } from "./pipelines";

export type SearchChoice = {
  runId: number;
  set: "test" | "dev";
  // The run's pipelines, the one with the best recall marked.
  pipelines: { pipeline: string; label: string; best: boolean }[];
  // The scored briefs, with how many of each answer key the chosen pipeline found in its top 100.
  briefs: { id: string; sentence: string; answerKeySize: number; found: number }[];
  pipeline: string;
  briefId: string;
  // How many people the chosen search's adaptive review checked when it stopped because it had read
  // as many as it may, not because people stopped passing; null when it did not stop so.
  stoppedAtLimit: number | null;
};

// Which search of the published run the Misses page shows: the pipeline and brief the link names,
// or by default the pipeline with the best recall, on the brief where it misses the most people,
// since the point is to be honest about the best one. Only the test briefs are scored when the run
// has any, as on the Results page.
export function chooseSearch(run: PublishedRun, wanted: { pipeline?: string; brief?: string }): SearchChoice {
  const set = run.settings.briefs.some((brief) => brief.set === "test") ? "test" : "dev";
  const scored = run.settings.briefs.filter((brief) => brief.set === set);
  const resultOf = (pipeline: string, briefId: string) => {
    const result = run.results.find((row) => row.pipeline === pipeline && row.briefId === briefId);
    if (!result) throw new Error(`Run ${run.id} has no result for brief ${briefId} in pipeline ${pipeline}`);
    return result;
  };
  const mean = (pipeline: string, score: (result: ReturnType<typeof resultOf>) => number) =>
    scored.reduce((sum, brief) => sum + score(resultOf(pipeline, brief.id)), 0) / scored.length;

  const [best] = run.settings.pipelines.toSorted(
    (a, b) =>
      mean(b, (result) => result.recallAt100) - mean(a, (result) => result.recallAt100) ||
      mean(b, (result) => result.precisionAt10) - mean(a, (result) => result.precisionAt10),
  );
  if (!best || scored.length === 0) throw new Error(`Run ${run.id} has no pipelines or no briefs`);
  const pipeline = run.settings.pipelines.find((name) => name === wanted.pipeline) ?? best;

  const briefs = scored.map((brief) => {
    const result = resultOf(pipeline, brief.id);
    return { id: brief.id, sentence: brief.sentence, answerKeySize: result.answerKeySize, found: result.foundInTop100 };
  });
  const [mostMissed] = briefs.toSorted((a, b) => b.answerKeySize - b.found - (a.answerKeySize - a.found));
  const briefId = briefs.find((brief) => brief.id === wanted.brief)?.id ?? mostMissed.id;
  const stopped = resultOf(pipeline, briefId).stoppedAtLimit;
  const limit = run.settings.criteriaCheck?.depth ?? null;
  if (stopped && limit === null) throw new Error(`Run ${run.id} has a review that stopped at its limit, but no review settings`);

  return {
    runId: run.id,
    set,
    pipelines: run.settings.pipelines.map((name) => ({ pipeline: name, label: pipelineLabel(name), best: name === best })),
    briefs,
    pipeline,
    briefId,
    stoppedAtLimit: stopped ? limit : null,
  };
}

// The misses of one search by reason, in the order reasons are tried, leaving out reasons nobody
// has; the people a full funnel's check wrongly failed are kept apart, as they were found.
export function groupMisses(misses: Miss[]): { missed: { reason: MissReason; misses: Miss[] }[]; checkWrong: Miss[] } {
  const missed = MISS_REASONS.filter((reason) => reason !== "check_wrong")
    .map((reason) => ({ reason, misses: misses.filter((miss) => miss.reason === reason) }))
    .filter((group) => group.misses.length > 0);
  return { missed, checkWrong: misses.filter((miss) => miss.reason === "check_wrong") };
}
