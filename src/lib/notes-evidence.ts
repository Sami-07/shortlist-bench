import { candidacyMatches, indexFacts, seatMatches, type Rule } from "./briefs";
import type { Firm } from "./firm";
import type { NoteFact } from "./note-plan";

// The facts a brief's rule tests for one person in its answer key that their finished visible
// record does not support: neither the CRM's own fields nor a planned note that `holds` says the
// finished record carries. Each tested fact needs one supporting source; a seat condition needs
// one matching seat whose row or note, and whose company details, are all supported.
export function unsupportedFacts(rule: Rule, firm: Firm, personId: number, holds: (seq: number, fact: NoteFact) => boolean): string[] {
  const person = firm.people[personId - 1];
  const visible = firm.visible.people[personId - 1];
  if (!person || !visible) throw new Error(`Person ${personId} is not in the firm`);
  const index = indexFacts(firm);
  const noted = (fact: NoteFact) =>
    (firm.notePlans[personId - 1] ?? []).some((note) => note.facts.some((planned) => JSON.stringify(planned) === JSON.stringify(fact)) && holds(note.seq, fact));
  const missing: string[] = [];

  if (rule.seat) {
    const condition = rule.seat;
    const supported = person.seats.some((seat, i) => {
      if (!seatMatches(condition, seat, index)) return false;
      // A stale profile lacks the newest seat; every other seat has its row.
      const shown = i < visible.workHistory.length || noted({ kind: "seat", seat: i + 1 });
      const company = firm.visible.companies[seat.companyId - 1];
      const details = Object.keys(condition.company ?? {}).every((attribute) => {
        if (attribute !== "stage" && attribute !== "ownership" && attribute !== "revenue") return true;
        return (company?.[attribute] ?? null) !== null || noted({ kind: "company", companyId: seat.companyId, attribute });
      });
      return shown && details;
    });
    if (!supported) missing.push(`seat ${JSON.stringify(condition)}`);
  }
  if (rule.relocatesTo && !noted({ kind: "relocation" })) missing.push(`relocates to ${rule.relocatesTo}`);
  if (rule.availability && !noted({ kind: "availability" })) missing.push(`job search ${rule.availability}`);
  if (rule.payUnderK !== undefined && !noted({ kind: "pay" })) missing.push(`pay under ${rule.payUnderK}k`);
  if (rule.wantsNext && !noted({ kind: "next seat" })) missing.push(`wants ${rule.wantsNext.level} ${rule.wantsNext.function} next`);
  if (rule.candidacy) {
    const condition = rule.candidacy;
    const supported = person.candidacies.filter(
      (candidacy) =>
        candidacyMatches(condition, candidacy, index) &&
        (visible.pastSearches.some((entry) => entry.searchId === candidacy.searchId) || noted({ kind: "candidacy", searchId: candidacy.searchId })),
    );
    if (supported.length < (condition.searches ?? 1)) missing.push(`past search ${JSON.stringify(condition)}`);
  }
  return missing;
}
