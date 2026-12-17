import type { Kysely } from "kysely";
import { z } from "zod";
import type { CriteriaChecker, PersonCheck } from "./criteria-check";
import type { PipelineDatabase } from "./db";
import type { Criterion } from "./funnel-criteria";
import { FUNNEL_SETTINGS, funnel, type FunnelDeps, type FunnelRequest, type FunnelSettings } from "./funnel";
import type { RankedPerson } from "./hybrid";
import type { CheckedPerson, SearchDetail } from "./search-detail";
import type { ProviderCall } from "./spend";
import { readRecords } from "./visible-record";

// How the criteria check reads the funnel's ranking: in pages of pageSize people, in the funnel's
// order, the people of a page checked at the same time. It stops at the end of a page once the last
// pageSize × emptyPages people it judged all failed a must-have, which is emptyPages pages in a row
// with nobody passing when it judged everyone, or once it has read depth people. A person whose
// check was refused, cut off or got no answer was not judged, so counts neither way. A run saves it.
export const Review = z.object({ pageSize: z.number(), emptyPages: z.number(), depth: z.number() });
export type Review = z.infer<typeof Review>;

// The two reviews tuned on the dev briefs (docs/tuning.md). Fixed, the default, checks the top 50
// at once. Adaptive goes on in pages of 10 until 30 people in a row fail, up to 500: it finds more
// right people on broad searches, but reviews about three times as many, one page after another.
export const REVIEWS = {
  fixed: { pageSize: 50, emptyPages: 1, depth: 50 },
  adaptive: { pageSize: 10, emptyPages: 3, depth: 500 },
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

// The full funnel: the funnel's retrieval, then a model checks the top people against the
// criteria, and those who pass every must-have criterion come first.
export async function fullFunnel(
  db: Kysely<PipelineDatabase>,
  request: FullFunnelRequest,
  deps: FullFunnelDeps,
  settings: FunnelSettings = FUNNEL_SETTINGS,
  review: Review = REVIEWS.fixed,
): Promise<FullFunnelResult> {
  // 1 to 3. Parse the query, search the two lanes and merge them into one pool.
  const found = await funnel(db, request, deps, settings);

  // 4. Check the pool page by page: read the page's visible records, then have the model judge each one.
  const checks: PersonCheck[] = [];
  const calls: ProviderCall[] = [];
  let readMs = 0;
  let checkMs = 0;
  let failedInARow = 0;
  const end = Math.min(review.depth, found.people.length);
  while (checks.length < end && failedInARow < review.pageSize * review.emptyPages) {
    const page = found.people.slice(checks.length, Math.min(checks.length + review.pageSize, end));
    const readStarted = deps.clock();
    const records = await readRecords(db, page.map((person) => person.personId));
    readMs += deps.clock() - readStarted;
    const run = await deps.checker.check(
      request.query,
      found.criteria,
      page.map((person) => {
        const record = records.get(person.personId);
        if (!record) throw new Error(`Person ${person.personId} has no visible record`);
        return record;
      }),
      deps.onCheck,
    );
    checkMs += run.latencyMs;
    calls.push(...run.calls);
    page.forEach((person, i) => {
      const check = run.checks[i];
      if (check?.personId !== person.personId) throw new Error(`The check returned no result for person ${person.personId}`);
      checks.push(check);
      if (passesMustHaves(found.criteria, check)) failedInARow = 0;
      else if (check.outcome === "checked") failedInARow++;
    });
  }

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
    detail: { criteria: found.criteria, lanes: found.lanes, checked, timing: { retrievalMs: found.latencyMs, readMs, checkMs } },
    latencyMs: found.latencyMs + readMs + checkMs,
    calls: [...found.calls, ...calls],
  };
}
