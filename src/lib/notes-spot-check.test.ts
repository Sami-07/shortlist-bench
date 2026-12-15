import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "./db";
import type { NoteReading } from "./notes-reading";
import { runSpotCheck, type SpotNote } from "./notes-spot-check";
import { spentUsd } from "./spend";
import { openTestDatabase } from "./test-database";

const nothing: NoteReading = {
  jobs: [],
  relocation_cities: [],
  job_search: "not stated",
  pay_k: [],
  next_roles: [],
  company_details: [],
  past_searches: [],
  other: [],
};

const message = (reading: NoteReading) =>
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
      return message({ ...nothing, job_search: "settled" });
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
    expect(first.map((result) => result.reading.job_search)).toEqual(["settled", "settled"]);
    expect(second).toEqual(first);
    expect(await spentUsd(db, "anthropic")).toBeCloseTo(2 * (900 * 0.1 + 120 * 0.5) / 1_000_000, 9);
  });
});
