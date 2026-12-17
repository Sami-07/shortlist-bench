import type { PersonCheck } from "./criteria-check";
import type { Review } from "./full-funnel";
import type { Criterion } from "./funnel-criteria";

// The criteria check's reviews and their stopping rule (see Review in src/lib/full-funnel.ts). This
// module imports only types, so the Search page's script can use the rule too.

// The two reviews tuned on the dev briefs (docs/tuning.md). Fixed checks the top 50 at once: live
// search and the stored examples use it, for the visitor's wait and the daily limit. Adaptive, the
// benchmark's default, goes on in pages of 10 until 40 people judged in a row fail, up to 1,000: it finds
// more right people on broad searches, but reviews nearly four times as many, one page after another.
export const REVIEWS = {
  fixed: { pageSize: 50, emptyPages: 1, depth: 50 },
  adaptive: { pageSize: 10, emptyPages: 4, depth: 1000 },
} satisfies Record<string, Review>;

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
