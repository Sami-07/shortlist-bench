import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import { z } from "zod";
import { checkRequest, type CriteriaChecker, type PersonCheck } from "./criteria-check";
import type { PipelineDatabase } from "./db";
import type { Criterion } from "./funnel-criteria";
import { FUNNEL_SETTINGS, funnel, type FunnelDeps, type FunnelRequest, type FunnelSettings } from "./funnel";
import { judgeHiveRequest } from "./judge-hive";
import { NOTES_MODEL } from "./notes-hive";
import type { RankedPerson } from "./hybrid";
import type { CheckedPerson, SearchDetail } from "./search-detail";
import type { ProviderCall } from "./spend";
import { readRecords, type VisibleRecord } from "./visible-record";

// How the criteria check reads the funnel's ranking: in pages of pageSize people, in the funnel's
// order, the people of a page checked at the same time. It stops at the end of a page once the last
// pageSize × emptyPages people it judged all failed a must-have, which is emptyPages pages in a row
// with nobody passing when it judged everyone, or once it has read depth people. A person whose
// check was refused, cut off or got no answer was not judged, so counts neither way. A run saves it.
export const Review = z.object({ pageSize: z.number(), emptyPages: z.number(), depth: z.number() });
export type Review = z.infer<typeof Review>;

// The two reviews tuned on the dev briefs (docs/tuning.md). Fixed checks the top 50 at once: live
// search and the stored examples use it, for the visitor's wait and the daily limit. Adaptive, the
// benchmark's default, goes on in pages of 10 until 40 people judged in a row fail, up to 1,000: it finds
// more right people on broad searches, but reviews nearly four times as many, one page after another.
export const REVIEWS = {
  fixed: { pageSize: 50, emptyPages: 1, depth: 50 },
  adaptive: { pageSize: 10, emptyPages: 4, depth: 1000 },
} satisfies Record<string, Review>;

// onCheck receives each checked person's result as soon as it is done.
export type FullFunnelDeps = FunnelDeps & { checker: CriteriaChecker; onCheck?: (check: PersonCheck) => void };
export type FullFunnelRequest = FunnelRequest & { limit: number };
export type FullFunnelResult = { people: RankedPerson[]; detail: SearchDetail; latencyMs: number; calls: ProviderCall[] };

// Whether the check found every must-have criterion met. A check that was refused, cut off or
// failed never passes.
export function passesMustHaves(criteria: Criterion[], check: PersonCheck): boolean {
  return check.outcome === "checked" && check.results.every((result, i) => result.pass || !criteria[i]?.mustHave);
}

// Whether a review is done: the last pageSize × emptyPages people the check judged all failed a
// must-have (see Review).
export function reviewDone(review: Review, criteria: Criterion[], checks: PersonCheck[]): boolean {
  let failedInARow = 0;
  for (const check of checks) {
    if (passesMustHaves(criteria, check)) failedInARow = 0;
    else if (check.outcome === "checked") failedInARow++;
  }
  return failedInARow >= review.pageSize * review.emptyPages;
}

// The final ranking of a review that read the first `reviewed` people of the funnel's order: those
// of them who passed come first, then everyone else, each in the funnel's order, as fullFunnel
// ranks. Nobody past the review passes.
export function reviewRanking(order: number[], passes: Set<number>, reviewed: number): number[] {
  const passed = new Set(order.slice(0, reviewed).filter((id) => passes.has(id)));
  return [...order.filter((id) => passed.has(id)), ...order.filter((id) => !passed.has(id))];
}

// A hash of the check requests a review could send, one for each person it can reach: the
// benchmark's batch step rebuilds them and must get the same hash, so its checks send what the
// live review would have, whatever else in the code has changed.
export function checkRequestsHash(settings: CriteriaChecker["settings"], query: string, criteria: Criterion[], records: VisibleRecord[]): string {
  const requests = records.map((record) =>
    settings.model === NOTES_MODEL ? judgeHiveRequest(query, criteria, record).body : checkRequest(settings, query, criteria, record),
  );
  return createHash("sha256").update(JSON.stringify(requests)).digest("hex");
}

// The full funnel: the funnel's retrieval, then a model checks the top people against the
// criteria, and those who pass every must-have criterion come first.
export async function fullFunnel(
  db: Kysely<PipelineDatabase>,
  request: FullFunnelRequest,
  deps: FullFunnelDeps,
  settings: FunnelSettings = FUNNEL_SETTINGS,
  review: Review,
): Promise<FullFunnelResult> {
  // 1 to 3. Parse the query, search the two lanes and merge them into one pool.
  const found = await funnel(db, request, deps, settings);

  // 4. Read the visible record of everyone the review can reach, then have the model judge them page
  // by page until the review is done.
  const reachable = found.people.slice(0, review.depth);
  const readStarted = deps.clock();
  const records = await readRecords(db, reachable.map((person) => person.personId));
  const readMs = deps.clock() - readStarted;
  const reachableRecords = reachable.map((person) => {
    const record = records.get(person.personId);
    if (!record) throw new Error(`Person ${person.personId} has no visible record`);
    return record;
  });
  const run = await deps.checker.check(
    request.query,
    found.criteria,
    reachableRecords,
    deps.onCheck,
    { size: review.pageSize, done: (checks) => reviewDone(review, found.criteria, checks) },
  );
  const checks = run.checks.map((check, i) => {
    if (check.personId !== reachable[i]?.personId) throw new Error(`The check's result ${i + 1} is not for the person given ${i + 1}th`);
    return check;
  });

  // 5. Order: those who pass every must-have criterion first, then the rest, each as the funnel ranked them.
  const passes = new Set(checks.filter((check) => passesMustHaves(found.criteria, check)).map((check) => check.personId));
  const ranked = [...found.people.filter((person) => passes.has(person.personId)), ...found.people.filter((person) => !passes.has(person.personId))];

  const rankOf = new Map(ranked.map((person, i) => [person.personId, i + 1]));
  const checked: CheckedPerson[] = checks.map((check) => ({
    personId: check.personId,
    rank: rankOf.get(check.personId) ?? 0,
    outcome: check.outcome,
    problem: check.problem,
    results: check.results,
    passesMustHaves: passes.has(check.personId),
  }));
  return {
    people: ranked.slice(0, request.limit),
    detail: {
      criteria: found.criteria,
      lanes: found.lanes,
      checked,
      reachable: reachable.map((person) => person.personId),
      stoppedAtLimit: review.pageSize < review.depth && checks.length === review.depth && !reviewDone(review, found.criteria, checks),
      requestsHash: checkRequestsHash(deps.checker.settings, request.query, found.criteria, reachableRecords),
      timing: { retrievalMs: found.latencyMs, readMs, checkMs: run.latencyMs },
    },
    latencyMs: found.latencyMs + readMs + run.latencyMs,
    calls: [...found.calls, ...run.calls],
  };
}
