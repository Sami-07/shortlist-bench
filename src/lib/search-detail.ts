import { z } from "zod";
import { Criterion } from "./funnel-criteria";

// What a funnel search saves beside its ranking, for the Search and Misses pages. The pipeline
// writes SearchDetail; the benchmark adds CriteriaTruth, which comes from hidden facts. Both are
// parsed with these schemas wherever they are written or read.

// Where in a person's visible record a quote was found. A company is the CRM's record of a company
// named in the person's work history, notes or past searches.
export const EvidenceSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("profile") }),
  z.object({ kind: z.literal("note"), date: z.string() }),
  z.object({ kind: z.literal("past_search"), year: z.number() }),
  z.object({ kind: z.literal("company"), name: z.string() }),
]);
export type EvidenceSource = z.infer<typeof EvidenceSource>;

// The check of one criterion for one person. quote is what the model quoted, and source is where
// code found it in the record. A pass needs a quote that was found, so a pass the model gave with a
// quote that is not in the record is saved as a fail with unproven set, keeping the quote with no
// source; it must never be shown as evidence. A fail keeps its quote only when it was found.
export const CriterionResult = z.object({
  pass: z.boolean(),
  quote: z.string().nullable(),
  source: EvidenceSource.nullable(),
  // The id of the record part the quote was found in (see src/lib/visible-record.ts), or null with
  // source. Two notes can share a date, so source alone cannot say which part to mark. Checks saved
  // before it was recorded have none.
  partId: z.string().nullable().default(null),
  unproven: z.boolean(),
});
export type CriterionResult = z.infer<typeof CriterionResult>;

// checked: the model answered and every criterion has a result. refused, cut_off (the reply hit its
// token limit) and failed (an error, or a reply that could not be read) have no results, say why
// in problem, and never pass.
export const CheckOutcome = z.enum(["checked", "refused", "cut_off", "failed"]);
export type CheckOutcome = z.infer<typeof CheckOutcome>;

export const CheckedPerson = z.object({
  personId: z.number(),
  // Place in the search's final ranking, from 1.
  rank: z.number(),
  outcome: CheckOutcome,
  problem: z.string().nullable(),
  // One per criterion, in the order of SearchDetail.criteria; empty unless checked.
  results: z.array(CriterionResult),
  passesMustHaves: z.boolean(),
});
export type CheckedPerson = z.infer<typeof CheckedPerson>;

export const SearchDetail = z.object({
  criteria: z.array(Criterion),
  // The people each lane found, in the lane's order.
  lanes: z.object({ structured: z.array(z.number()), notes: z.array(z.number()) }),
  // Everyone sent to the criteria check, in the order it read them. Empty for Funnel retrieval.
  checked: z.array(CheckedPerson),
  // A full funnel's whole order, everyone its review could reach, so the benchmark can check people
  // past where the review stopped (src/lib/bench-complete.ts). Searches saved before have none.
  reachable: z.array(z.number()).optional(),
  // Whether a full funnel's adaptive review ended because it had read as many people as it may, not
  // because people stopped passing, so more may match. Fixed reviews, which always read their number,
  // hold false; searches saved before have none.
  stoppedAtLimit: z.boolean().optional(),
  // A full funnel's checkRequestsHash over everyone in reachable. Searches saved before have none.
  requestsHash: z.string().optional(),
  // Where a full funnel search's latency went: retrieval (parsing, both lanes and the merge),
  // reading the checked people's records, and the check. Funnel retrieval has none.
  timing: z.object({ retrievalMs: z.number(), readMs: z.number(), checkMs: z.number() }).optional(),
});
export type SearchDetail = z.infer<typeof SearchDetail>;

// For each checked person, whether each criterion is true by hidden facts, in the criteria's order,
// or null where the truth cannot be told (see criteriaTruth).
export const CriteriaTruth = z.array(z.object({ personId: z.number(), truth: z.array(z.boolean().nullable()) }));
export type CriteriaTruth = z.infer<typeof CriteriaTruth>;
