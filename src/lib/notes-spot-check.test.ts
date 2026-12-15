import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "./db";
import type { FactDetail, NoteInput } from "./notes";
import { compareReading, runSpotCheck, type SpotNote, type SpotReading } from "./notes-spot-check";
import { spentUsd } from "./spend";
import { openTestDatabase } from "./test-database";

const nothing: SpotReading = {
  jobs: [],
  relocation_places: [],
  job_search: "not stated",
  pay_figures_k: [],
  next_roles: [],
  company_details: [],
  past_searches: [],
  other_facts: [],
};
const note = (facts: FactDetail[]): NoteInput => ({
  seq: 1,
  writtenOn: "2026-05-04",
  kind: "call",
  recruiter: { name: "Dana Whitlock", style: "terse" },
  facts,
});
const compare = (reading: Partial<SpotReading>, facts: FactDetail[]) =>
  compareReading({ ...nothing, ...reading }, note(facts)).map((finding) => `${finding.problem} ${finding.kind}`);

const seat: FactDetail = {
  kind: "seat",
  company: "Kestrelmead Labs",
  function: "Engineering",
  level: "VP",
  startYear: 2021,
  endYear: null,
  held: "now",
  newMove: false,
};
const finalist: FactDetail = {
  kind: "candidacy",
  company: "Ashgrove Systems",
  function: "Sales",
  level: "C-level",
  year: 2022,
  stage: "finalist",
  reason: "client chose someone else",
};

describe("comparing the spot check's reading with the plan", () => {
  it("finds nothing when the reading holds exactly the planned facts", () => {
    expect(
      compare(
        {
          jobs: [{ title: "VP Engineering", company: "Kestrelmead Labs", years: [2021], held_on_note_date: true }],
          job_search: "settled, not looking",
          pay_figures_k: [275],
          relocation_places: ["the Bay Area"],
          past_searches: [{ role: "CRO", client: "Ashgrove Systems", year: 2022, furthest_stage: "finalist", placed: false }],
        },
        [
          seat,
          { kind: "availability", availability: "settled" },
          { kind: "pay", fromK: 250, topK: 300 },
          { kind: "relocation", cities: ["San Francisco"] },
          finalist,
        ],
      ),
    ).toEqual([]);
  });

  it("reports facts the reading holds that the plan does not, and planned facts it lost", () => {
    expect(compare({ job_search: "open to the right role", other_facts: [{ kind: "place", text: "based in Boston" }] }, [seat])).toEqual([
      "lost seat",
      "added job search",
      "added other",
    ]);
    expect(
      compare(
        {
          jobs: [{ title: "VP Engineering", company: "Kestrelmead Labs", years: [2021], held_on_note_date: true }],
          other_facts: [
            { kind: "date or length of time", text: "there since 2021" },
            { kind: "hint about pay", text: "pay not discussed" },
            { kind: "date or length of time", text: "a 15-minute call" },
          ],
        },
        [seat],
      ),
    ).toEqual(["added other", "added other"]);
    const publicCompany: FactDetail[] = [
      { kind: "company", company: "Kestrelmead Labs", attribute: "stage", value: "Public", worksThere: true },
      { kind: "company", company: "Kestrelmead Labs", attribute: "ownership", value: "public", worksThere: true },
    ];
    expect(
      compare(
        {
          jobs: [{ title: "not stated", company: "Kestrelmead Labs", years: [], held_on_note_date: true }],
          company_details: [{ company: "Kestrelmead Labs", detail: "publicly listed" }],
        },
        publicCompany,
      ),
    ).toEqual([]);
    expect(compare({ pay_figures_k: [275], other_facts: [{ kind: "hint about pay", text: "firm on $275k" }] }, [{ kind: "pay", fromK: 250, topK: 300 }])).toEqual([]);
    expect(compare({ pay_figures_k: [310] }, [{ kind: "pay", fromK: 250, topK: 300 }])).toEqual(["lost pay"]);
    expect(compare({ job_search: "actively looking" }, [{ kind: "availability", availability: "open" }])).toEqual([
      "lost job search",
      "added job search",
    ]);
    expect(
      compare(
        { past_searches: [{ role: "CRO", client: "Ashgrove Systems", year: 2022, furthest_stage: "shortlisted", placed: false }] },
        [finalist],
      ),
    ).toEqual(["lost past search", "added past search"]);
    expect(compare({ next_roles: ["CFO"] }, [{ kind: "next seat", function: "Finance", level: "SVP" }])).toEqual([
      "lost next role",
      "added next role",
    ]);
  });
});

const message = (reading: SpotReading) =>
  new Response(
    JSON.stringify({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [{ type: "text", text: JSON.stringify(reading) }],
      stop_reason: "end_turn",
      usage: { input_tokens: 900, output_tokens: 120, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

describe("the spot check run", () => {
  let db: Kysely<Database>;
  let dir: string;
  beforeEach(async () => {
    db = await openTestDatabase();
    dir = await mkdtemp(join(tmpdir(), "spot-check-"));
  });
  afterEach(async () => {
    await db.destroy();
    await rm(dir, { recursive: true, force: true });
  });

  const notes: SpotNote[] = [
    { personId: 3, seq: 1, name: "Mina Brennan", writtenOn: "2025-04-14", kind: "call", text: "Mina is settled, not looking." },
    { personId: 3, seq: 2, name: "Mina Brennan", writtenOn: "2026-06-20", kind: "note", text: "Expects about $575k." },
  ];

  it("reads each note once with a structured-output Haiku call that sees the note but no plan, and keeps the readings", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return message({ ...nothing, job_search: "settled, not looking" });
    };
    const deps = { db, fetch, apiKey: "test-key", cacheDir: dir, job: { name: "notes-spot-check", budgetUsd: 1, log: () => {} } };

    const first = await runSpotCheck(deps, notes);
    const second = await runSpotCheck(deps, notes);

    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({
      model: "claude-haiku-5-5",
      thinking: { type: "disabled" },
      output_config: { effort: "low", format: { type: "json_schema" } },
    });
    // The notes are read in parallel, so the calls may arrive in either order.
    const firstNote = bodies.map((body) => JSON.stringify(body)).find((body) => body.includes("Mina is settled, not looking."));
    expect(firstNote).toContain("2025-04-14");
    expect(first.map((result) => result.reading.job_search)).toEqual(["settled, not looking", "settled, not looking"]);
    expect(second).toEqual(first);
    expect(await spentUsd(db, "anthropic")).toBeCloseTo(2 * (900 * 0.1 + 120 * 0.5) / 1_000_000, 9);
  });
});
