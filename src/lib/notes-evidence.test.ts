import { describe, expect, it } from "vitest";
import { answerKey, BRIEFS } from "./briefs";
import { generateFirm } from "./firm";
import { readSavedReading, unsupportedFacts } from "./notes-evidence";
import { EMPTY_READING } from "./notes-reading";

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

  it("finds a planned fact whatever order its fields were stored in", () => {
    const stale = keyed.find(
      ({ brief, personId }) => brief.rule.seat?.when === "current" && (firm.visible.people[personId - 1]?.workHistory.length ?? 0) < (firm.people[personId - 1]?.seats.length ?? 0),
    );
    if (!stale) throw new Error("no answer-key person with a stale profile for a current-seat brief");
    const reordered = structuredClone(firm);
    for (const note of reordered.notePlans[stale.personId - 1] ?? []) note.facts = note.facts.map((fact) => Object.fromEntries(Object.entries(fact).reverse()) as typeof fact);
    expect(unsupportedFacts(stale.brief.rule, reordered, stale.personId, () => true)).toEqual([]);
  });
});

describe("reading a saved blind reading back", () => {
  const call = (content: string, finishReason = "stop") => ({
    startedAt: "2026-12-16T00:00:00Z",
    reply: { status: 200, costUsd: 0, body: JSON.stringify({ choices: [{ message: { content }, finish_reason: finishReason }] }) },
  });

  it("reads a reading made before the reading gained its newer fields", () => {
    const old = { jobs: [], relocation_cities: ["London"], job_search: "open", pay_k: [], next_roles: [], company_details: [], past_searches: [] };
    const read = readSavedReading(call(JSON.stringify({ note_1: old })), [1]);
    expect(read).toEqual({ ok: true, readings: new Map([[1, { ...EMPTY_READING, relocation_places: ["London"], job_search: "open" }]]) });
  });

  it("says what is wrong with a saved reading it cannot use", () => {
    expect(readSavedReading(call("{}", "length"), [1])).toEqual({ ok: false, problems: ["the reply was cut off at the token limit"] });
    expect(readSavedReading(call(JSON.stringify({ note_1: { ...EMPTY_READING, job_search: "keen" } })), [1])).toEqual({
      ok: false,
      problems: [expect.stringMatching(/^the reading of note 1 is not a reading: Invalid option/)],
    });
    expect(readSavedReading(call(JSON.stringify({ note_2: EMPTY_READING })), [1])).toEqual({ ok: false, problems: [expect.stringMatching(/^the reading of note 1 is not a reading/)] });
  });
});
