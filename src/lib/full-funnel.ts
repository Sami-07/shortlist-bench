import type { Kysely } from "kysely";
import type { CriteriaChecker, PersonCheck } from "./criteria-check";
import type { PipelineDatabase } from "./db";
import type { Criterion } from "./funnel-criteria";
import { FUNNEL_SETTINGS, funnel, type FunnelDeps, type FunnelRequest, type FunnelSettings } from "./funnel";
import type { RankedPerson } from "./hybrid";
import type { CheckedPerson, SearchDetail } from "./search-detail";
import type { ProviderCall } from "./spend";
import { readRecords } from "./visible-record";

// How many of the reranked people the criteria check reads, in rerank order. A run saves it.
export const CHECK_DEPTH = 50;

// onCheck receives each checked person's result as soon as it is done.
export type FullFunnelDeps = FunnelDeps & { checker: CriteriaChecker; onCheck?: (check: PersonCheck) => void };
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
  request: FunnelRequest,
  deps: FullFunnelDeps,
  settings: FunnelSettings = FUNNEL_SETTINGS,
  depth: number = CHECK_DEPTH,
): Promise<FullFunnelResult> {
  // The final order sorts the people who pass by their rerank score, so only reranked people can be checked.
  if (depth > settings.rerankDepth) throw new Error(`The criteria check reads ${depth} people but only ${settings.rerankDepth} are reranked`);

  // 1 to 4. Parse the query, search the two lanes, merge them and rerank the top of the pool.
  const found = await funnel(db, request, deps, settings);

  // 5. Check the top people: read their visible records, then have the model judge each one.
  const readStarted = deps.clock();
  const top = found.people.slice(0, Math.min(depth, found.reranked));
  const records = await readRecords(db, top.map((person) => person.personId));
  const readMs = deps.clock() - readStarted;
  const run = await deps.checker.check(
    request.query,
    found.criteria,
    top.map((person) => {
      const record = records.get(person.personId);
      if (!record) throw new Error(`Person ${person.personId} has no visible record`);
      return record;
    }),
    deps.onCheck,
  );

  // 6. Order: those who pass every must-have criterion first, by rerank score, then the rest as
  // the funnel ranked them.
  const passes = new Set(run.checks.filter((check) => passesMustHaves(found.criteria, check)).map((check) => check.personId));
  const people = [...found.people.filter((person) => passes.has(person.personId)), ...found.people.filter((person) => !passes.has(person.personId))];

  const rankOf = new Map(people.map((person, i) => [person.personId, i + 1]));
  const checked: CheckedPerson[] = top.map((person, i) => {
    const check = run.checks[i];
    if (check?.personId !== person.personId) throw new Error(`The check returned no result for person ${person.personId}`);
    return {
      personId: person.personId,
      rank: rankOf.get(person.personId) ?? 0,
      rerankScore: person.score,
      outcome: check.outcome,
      problem: check.problem,
      results: check.results,
      passesMustHaves: passes.has(person.personId),
    };
  });
  return {
    people,
    detail: { criteria: found.criteria, lanes: found.lanes, checked, timing: { retrievalMs: found.latencyMs, readMs, checkMs: run.latencyMs } },
    latencyMs: found.latencyMs + readMs + run.latencyMs,
    calls: [...found.calls, ...run.calls],
  };
}
