import { describe, expect, it } from "vitest";
import { answerKey, BRIEFS, type SeatRule } from "./briefs";
import { REAL_COMPANY_BLOCKLIST } from "./firm-lists";
import { FIRM_YEAR, generateFirm, isBlockedCompanyName, LEVELS, titleVariants } from "./firm";

const t1 = BRIEFS.find((brief) => brief.id === "T1");
if (!t1) throw new Error("T1 is missing");

describe("generateFirm", () => {
  it("gives the same firm for the same seed", () => {
    expect(generateFirm({ seed: 7, size: 60, briefs: BRIEFS })).toEqual(generateFirm({ seed: 7, size: 60, briefs: BRIEFS }));
  });

  it("leaves earlier people and every company unchanged when the firm grows", () => {
    const small = generateFirm({ seed: 7, size: 60, briefs: BRIEFS });
    const large = generateFirm({ seed: 7, size: 240, briefs: BRIEFS });

    expect(large.people.slice(0, 60)).toEqual(small.people);
    expect(large.visible.people.slice(0, 60)).toEqual(small.visible.people);
    expect(large.companies).toEqual(small.companies);
    expect(large.visible.companies).toEqual(small.visible.companies);
  });

  it("gives a different firm for a different seed", () => {
    const a = generateFirm({ seed: 7, size: 60, briefs: BRIEFS });
    const b = generateFirm({ seed: 8, size: 60, briefs: BRIEFS });
    expect(b.people).not.toEqual(a.people);
  });
});

describe("the 200-person firm", () => {
  const firm = generateFirm({ seed: 1, size: 200, briefs: BRIEFS });
  const key = answerKey(t1.rule, firm);
  const notInKey = (rule: SeatRule) => answerKey(rule, firm).filter((id) => !key.includes(id));

  it("has a usable answer key for T1", () => {
    expect(key.length).toBeGreaterThanOrEqual(10);
    expect(key.length).toBeLessThanOrEqual(80);
  });

  it("has near-misses for T1: the right seat in the wrong years, and the right company type in another function", () => {
    const anyYears = { ...t1.rule, from: 1900, to: FIRM_YEAR };
    const otherFunctions = (["Product", "Sales", "Marketing", "Finance", "Customer Success"] as const).flatMap((f) =>
      notInKey({ ...t1.rule, function: f }),
    );
    expect(notInKey(anyYears).length).toBeGreaterThanOrEqual(5);
    expect(new Set(otherFunctions).size).toBeGreaterThanOrEqual(5);
  });

  it("shows every answer-key person's matching seat in their visible work history", () => {
    for (const id of key) {
      const facts = firm.people[id - 1];
      const visible = firm.visible.people[id - 1];
      const matching = answerKey(t1.rule, { companies: firm.companies, people: [{ id, seats: facts?.seats ?? [] }] });
      expect(matching).toEqual([id]);
      const shown = facts?.seats.some(
        (seat) =>
          seat.function === "Engineering" &&
          seat.level === "VP" &&
          visible?.workHistory.some(
            (row) =>
              row.companyId === seat.companyId &&
              row.startYear === seat.startYear &&
              row.endYear === seat.endYear &&
              titleVariants("Engineering", "VP").includes(row.title),
          ),
      );
      expect(shown).toBe(true);
    }
  });

  it("gives every person a career of ordered seats that never step down a level", () => {
    for (const person of firm.people) {
      expect(person.seats.at(-1)?.endYear).toBeNull();
      person.seats.slice(1).forEach((seat, i) => {
        const previous = person.seats[i];
        expect(seat.startYear).toBe(previous?.endYear);
        expect(LEVELS.indexOf(seat.level)).toBeGreaterThanOrEqual(LEVELS.indexOf(previous?.level ?? "Director"));
      });
    }
  });
});

describe("the visible record's planted mess", () => {
  const firm = generateFirm({ seed: 1, size: 2000, briefs: BRIEFS });

  it("leaves the funding stage off about a fifth of companies", () => {
    const missing = firm.visible.companies.filter((company) => company.stage === null).length;
    expect(missing / firm.visible.companies.length).toBeGreaterThan(0.17);
    expect(missing / firm.visible.companies.length).toBeLessThan(0.23);
  });

  it("writes about half of all seats with a title variant instead of the plain form", () => {
    const rows = firm.people.flatMap((person, i) =>
      person.seats.map((seat, j) => ({ seat, title: firm.visible.people[i]?.workHistory[j]?.title })),
    );
    const variants = rows.filter(({ seat, title }) => title !== titleVariants(seat.function, seat.level)[0]).length;
    expect(variants / rows.length).toBeGreaterThan(0.45);
    expect(variants / rows.length).toBeLessThan(0.55);
  });

  it("uses no name of a well-known real company", () => {
    expect(isBlockedCompanyName("Stripe")).toBe(true);
    expect(isBlockedCompanyName("Juniper Networks")).toBe(true);
    expect(isBlockedCompanyName("Kestrel Labs")).toBe(false);
    for (const company of firm.visible.companies) expect(isBlockedCompanyName(company.name)).toBe(false);
    expect(new Set(firm.visible.companies.map((company) => company.name)).size).toBe(firm.visible.companies.length);
    expect(REAL_COMPANY_BLOCKLIST.length).toBeGreaterThan(100);
  });
});
