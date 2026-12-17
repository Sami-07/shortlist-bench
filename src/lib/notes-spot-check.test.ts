import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "./db";
import type { NoteReading } from "./notes-reading";
import type { NoteInput } from "./notes";
import { runSpotCheck, spotFindings, type SpotNote } from "./notes-spot-check";
import { spentUsd } from "./spend";
import { openTestDatabase } from "../test-helpers/test-database";

const nothing: NoteReading = {
  jobs: [],
  relocation_places: [],
  job_search: "not stated",
  pay_k: [],
  next_roles: [],
  company_details: [],
  past_searches: [],
  step_up: [],
  implied_jobs: [],
  other: [],
  unclear_sentences: [],
};

const message = (reading: NoteReading, inputTokens = 900) =>
  new Response(
    JSON.stringify({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "text", text: JSON.stringify(reading) },
      ],
      stop_reason: "end_turn",
      usage: { input_tokens: inputTokens, output_tokens: 120, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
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

  it("reads each note once with a structured-output Haiku call that thinks first, sees the note but no plan, and keeps the readings", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return message({ ...nothing, job_search: "settled" });
    };
    const deps = { db, fetch, apiKey: "test-key", cacheDir: dir, job: { name: "notes-spot-check", budgetUsd: 1, log: () => {} } };

    const first = await runSpotCheck(deps, notes);
    const second = await runSpotCheck(deps, notes);

    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ model: "claude-haiku-5-5", output_config: { effort: "medium", format: { type: "json_schema" } } });
    expect(bodies[0]).not.toHaveProperty("thinking");
    // The notes are read in parallel, so the calls may arrive in either order.
    const firstNote = bodies.map((body) => JSON.stringify(body)).find((body) => body.includes("Mina is settled, not looking."));
    expect(firstNote).toContain("2025-04-14");
    expect(first.results.map((result) => result.reading.job_search)).toEqual(["settled", "settled"]);
    expect(second).toEqual(first);
    expect(await spentUsd(db, "anthropic")).toBeCloseTo(2 * (900 * 0.1 + 120 * 0.5) / 1_000_000, 9);
  });

  const many: SpotNote[] = Array.from({ length: 8 }, (_, i) => ({ personId: 10 + i, seq: 1, name: "Mina Brennan", writtenOn: "2025-04-14", kind: "call", text: `Note ${i}.` }));

  it("stops making calls once the budget runs out, and returns every reading already paid for", async () => {
    let calls = 0;
    const fetch: typeof globalThis.fetch = async () => {
      calls++;
      return message({ ...nothing, job_search: "settled" });
    };
    const lines: string[] = [];
    const run = await runSpotCheck({ db, fetch, apiKey: "test-key", cacheDir: dir, job: { name: "notes-spot-check", budgetUsd: 0.01, log: (line) => lines.push(line) } }, many);

    expect(run.stoppedBy).toContain("budget");
    expect(run.results.length).toBeGreaterThan(0);
    expect(run.results).toHaveLength(calls);
    expect(run.unread).toBe(many.length - calls);
  });

  it("keeps a paid reading when its cost cannot be settled, so a rerun does not pay for it again", async () => {
    const job = { name: "notes-spot-check", budgetUsd: 1, log: () => {} };
    const costly: typeof globalThis.fetch = async () => message({ ...nothing, job_search: "settled" }, 10_000_000);
    const first = await runSpotCheck({ db, fetch: costly, apiKey: "test-key", cacheDir: dir, job }, notes.slice(0, 1));
    expect(first.stoppedBy).toContain("was reserved");

    let calls = 0;
    const fetch: typeof globalThis.fetch = async () => {
      calls++;
      return message(nothing);
    };
    const second = await runSpotCheck({ db, fetch, apiKey: "test-key", cacheDir: dir, job }, notes.slice(0, 1));
    expect(calls).toBe(0);
    expect(second.results.map((result) => result.reading.job_search)).toEqual(["settled"]);
  });

  it("reports a note it cannot read without the response body, and reads the others", async () => {
    const lines: string[] = [];
    const fetch: typeof globalThis.fetch = async (_url, init) =>
      String(init?.body).includes("Mina is settled") ? new Response("secret body text", { status: 400 }) : message(nothing);
    const run = await runSpotCheck({ db, fetch, apiKey: "test-key", cacheDir: dir, job: { name: "notes-spot-check", budgetUsd: 1, log: (line) => lines.push(line) } }, notes);

    expect(run.results).toHaveLength(1);
    expect(run.unread).toBe(1);
    expect(lines.join("\n")).toContain("HTTP 400");
    expect(lines.join("\n")).not.toContain("secret");
  });
});

describe("the spot check's findings", () => {
  const note: NoteInput = {
    seq: 1,
    writtenOn: "2026-05-04",
    kind: "call",
    recruiter: { name: "Dana Whitlock", style: "terse", habits: [] },
    facts: [{ kind: "pay", fromK: 250, topK: 300, say: "indirect", how: "" }],
    workTopic: null,
    smallTalk: null,
    manner: "calm",
    opening: "Open with the person's first name.",
  };

  it("counts facts that leaked in or got lost, and leaves how clearly a sentence reads to the notes job", () => {
    const kinds = (reading: NoteReading) => spotFindings(reading, note, "Ada Moreno").map((finding) => `${finding.problem} ${finding.kind}`);
    expect(kinds({ ...nothing, pay_k: [275], unclear_sentences: ["Her expected pay is 275."] })).toEqual([]);
    expect(kinds({ ...nothing, unclear_sentences: ["Her expected pay is 275."] })).toEqual(["lost pay"]);
    expect(kinds({ ...nothing, pay_k: [275], job_search: "settled" })).toEqual(["added job search"]);
  });

  it("takes a job read with no function and no level, such as 'her current job', as no fact", () => {
    const job = { company: "her current employer (not named)", start_year: null, end_year: null, current: true };
    const kinds = (jobs: NoteReading["jobs"]) => spotFindings({ ...nothing, pay_k: [275], jobs }, note, "Ada Moreno").map((finding) => `${finding.problem} ${finding.kind}`);
    expect(kinds([{ ...job, function: "not stated", level: "not stated" }])).toEqual([]);
    expect(kinds([{ ...job, function: "Finance", level: "not stated" }])).toEqual(["added job"]);
    expect(kinds([{ ...job, function: "not stated", level: "Director" }])).toEqual(["added job"]);
  });
});
