import { describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import { writeFirm } from "./firm";
import { openTestDatabases } from "../test-helpers/test-database";
import { fixture } from "../test-helpers/test-firm";
import { readRecords, renderRecord } from "./visible-record";

describe("a person's visible record for the criteria check", () => {
  it("holds the headline, the profile, dated notes, past searches and the records of companies only a note names, read through the pipeline login", async () => {
    const { owner, pipeline, close } = await openTestDatabases();
    await writeFirm(owner, fixture, BRIEFS);
    await owner
      .insertInto("visible.chunk")
      .values([
        { person_id: 1, kind: "note", note_seq: 2, body: "Amara Okafor · VP Sales · call summary · 2025-09-08\nNew job: SVP Sales at Ochre Works, since 2025." },
        { person_id: 1, kind: "note", note_seq: 1, body: "Amara Okafor · VP Sales · note · 2023-01-27\nStill at Umber Digital, happy there." },
        { person_id: 1, kind: "past_search", body: "Amara Okafor · VP Sales · past search · 2021\n2021 · VP Sales search for Kestrel Labs · finalist (not placed, timing)" },
      ])
      .execute();

    const record = (await readRecords(pipeline, [1])).get(1);

    expect(record?.name).toBe("Amara Okafor");
    expect(record?.headline).toBe("VP Sales at Umber Digital");
    expect(record?.parts.map((part) => [part.id, part.evidence])).toEqual([
      ["profile", { kind: "profile" }],
      ["note 1", { kind: "note", date: "2023-01-27" }],
      ["note 2", { kind: "note", date: "2025-09-08" }],
      ["past search 1", { kind: "past_search", year: 2021 }],
      // Umber Digital is in her work history, so its details are already in the profile.
      ["company 1", { kind: "company", name: "Kestrel Labs" }],
      ["company 2", { kind: "company", name: "Ochre Works" }],
    ]);
    expect(record?.parts[0]?.text).toContain("VP Sales, Umber Digital (martech, under $10M revenue, under 50 people, HQ Austin), 2018 to present");
    expect(record?.parts[2]?.text).toBe("New job: SVP Sales at Ochre Works, since 2025.");
    expect(record?.parts[5]?.text).toBe("Ochre Works (healthtech, Series C, venture-backed, $50-100M revenue, 200 to 500 people, HQ Boston)");
    expect(renderRecord(record ?? { personId: 0, name: "", headline: "", parts: [] })).toContain("[note 2] a call summary written on 2025-09-08\nNew job:");
    await close();
  });

  it("finds a company a note names only as whole words, and not a shorter name inside a longer one", async () => {
    const { owner, pipeline, close } = await openTestDatabases();
    await writeFirm(owner, fixture, BRIEFS);
    await owner
      .insertInto("visible.company")
      .values({ id: 9, name: "Ochre Works Health", industry: "healthtech", stage: null, ownership: null, revenue: null, headcount: "under 50", hq: "Boston" })
      .execute();
    await owner
      .insertInto("visible.chunk")
      .values({ person_id: 1, kind: "note", note_seq: 1, body: "Amara Okafor · VP Sales · note · 2024-05-02\nNow at Ochre Works Health. Turned down Kestrel Labsworth." })
      .execute();

    const record = (await readRecords(pipeline, [1])).get(1);

    expect(record?.parts.filter((part) => part.id.startsWith("company")).map((part) => part.evidence)).toEqual([{ kind: "company", name: "Ochre Works Health" }]);
    await close();
  });
});
