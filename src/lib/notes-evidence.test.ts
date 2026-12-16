import { describe, expect, it } from "vitest";
import { answerKey, BRIEFS } from "./briefs";
import { generateFirm } from "./firm";
import { unsupportedFacts } from "./notes-evidence";

const firm = generateFirm({ seed: 1, size: 2000, briefs: BRIEFS });
const keyed = BRIEFS.flatMap((brief) => answerKey(brief.rule, firm).map((personId) => ({ brief, personId })));

describe("answer-key evidence", () => {
  it("finds every tested fact supported when every planned note is in the finished record", () => {
    expect(keyed.length).toBeGreaterThan(100);
    for (const { brief, personId } of keyed) expect(unsupportedFacts(brief.rule, firm, personId, () => true), `${brief.id} ${personId}`).toEqual([]);
  });

  it("names a tested fact that only a note carries when that note is not in the finished record", () => {
    const moving = keyed.find(({ brief }) => brief.rule.relocatesTo !== undefined);
    if (!moving) throw new Error("no answer-key person for a relocation brief");
    expect(unsupportedFacts(moving.brief.rule, firm, moving.personId, (_, fact) => fact.kind !== "relocation")).toEqual([`relocates to ${moving.brief.rule.relocatesTo}`]);
  });

  it("finds a stale profile's newest seat only in its note", () => {
    const stale = keyed.find(
      ({ brief, personId }) => brief.rule.seat?.when === "current" && (firm.visible.people[personId - 1]?.workHistory.length ?? 0) < (firm.people[personId - 1]?.seats.length ?? 0),
    );
    if (!stale) throw new Error("no answer-key person with a stale profile for a current-seat brief");
    expect(unsupportedFacts(stale.brief.rule, firm, stale.personId, (_, fact) => fact.kind !== "seat").some((fact) => fact.startsWith("seat "))).toBe(true);
  });
});
