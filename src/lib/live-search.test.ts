import { sql, type Kysely } from "kysely";
import { format } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAccessKey, DEFAULT_DAILY_SEARCHES, revokeAccessKey } from "./access-keys";
import type { Database } from "./db";
import { embedChunks } from "./embed";
import { generateFirm, writeFirm, type Firm } from "./firm";
import { LIVE_SEARCH_JOB, linkDailySearches, openLink, openLiveSearch, REFUSALS, readQuery, runLiveSearch, type LiveEvent, type LiveSearchDeps } from "./live-search";
import { jobSpentUsd } from "./spend";
import { openTestDatabases } from "../test-helpers/test-database";
import { fixture } from "../test-helpers/test-firm";
import { fakeVoyage } from "../test-helpers/test-voyage";
import { voyageClient } from "./voyage";

const QUERY = "fintech engineering leaders";
const NOT_WORKING = "This link does not work. Ask the sender for a new one.";

// The Messages API as it answered on 2026-12-16, in the shape queryParser and the criteria check
// read: the parse request reads every query as one fintech must-have, and the check fails every
// criterion with nothing quoted. answer can replace any reply, by the request's body.
function fakeAnthropic(answer: (body: string) => Response | null = () => null) {
  const reply = (text: string, inputTokens: number) =>
    new Response(
      JSON.stringify({
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
        usage: { input_tokens: inputTokens, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      }),
      { status: 200 },
    );
  return async (body: string): Promise<Response> => {
    const replaced = answer(body);
    if (replaced) return replaced;
    // Only the parse request has its instructions as one string.
    if (typeof z.object({ system: z.unknown() }).parse(JSON.parse(body)).system === "string") {
      return reply(JSON.stringify({ criteria: [{ field: "industry", value: ["fintech"], must_have: true }] }), 2000);
    }
    return reply(JSON.stringify({ checks: [{ criterion: 1, source: "", quote: "", pass: false }] }), 1000);
  };
}

// The fixture firm, or the one given, embedded, with an active key for one test recipient, and a fetch that sends
// Anthropic's requests to fakeAnthropic and Voyage's to fakeVoyage, counting every request.
async function setUp({
  anthropic = fakeAnthropic(),
  voyageAnswer,
  firm = fixture,
}: { anthropic?: (body: string) => Promise<Response>; voyageAnswer?: (url: string) => Response | null; firm?: Firm } = {}) {
  const databases = await openTestDatabases();
  await writeFirm(databases.owner, firm, []);
  const voyage = fakeVoyage();
  const embedJob = { name: "embed", budgetUsd: 1, log: () => {} };
  await embedChunks({ db: databases.owner, voyage: voyageClient({ fetch: voyage.fetch, apiKey: "k", ledger: databases.owner, job: embedJob, tier: "1" }), log: () => {} }, { personIds: null });
  const key = await createAccessKey(databases.owner, "test-a", DEFAULT_DAILY_SEARCHES);
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push(url);
    if (url === "https://api.anthropic.com/v1/messages") return anthropic(String(init?.body));
    return voyageAnswer?.(url) ?? voyage.fetch(input, init);
  };
  const deps: LiveSearchDeps = { pipeline: databases.pipeline, live: databases.live, fetch, anthropicKey: "a", voyageKey: "v" };
  return { ...databases, key, deps, requests };
}

async function readLimits(owner: Kysely<Database>) {
  const { rows } = await sql<{ total_usd: number; day_usd: number; search_usd: number; anthropic_cap_usd: number }>`select * from live.limits()`.execute(owner);
  if (!rows[0]) throw new Error("live.limits() returned no row");
  return rows[0];
}

// Records spending in the ledger as settled calls, made now unless a time is given.
const spend = (owner: Kysely<Database>, job: string, usd: number, createdAt = new Date()) =>
  owner.insertInto("spend").values({ provider: "anthropic", job, model: "claude-haiku-5-5", reserved_usd: usd, cost_usd: usd, created_at: createdAt }).execute();

const searchLog = (owner: Kysely<Database>) =>
  owner.selectFrom("live.search").innerJoin("live.access_key", "live.access_key.id", "live.search.key_id").select(["label", "query", "outcome", "started_at", "left_at", "finished_at", "latency_ms", "waited_ms", "cost_usd"]).orderBy("live.search.id").execute();

// Opens and runs a search to its end, collecting what it streams.
async function search(deps: LiveSearchDeps, key: string, signal = new AbortController().signal) {
  const opened = await openLiveSearch(deps.live, key, QUERY);
  if (!opened.ok) throw new Error(opened.message);
  const events: LiveEvent[] = [];
  await runLiveSearch(deps, opened.search, (event) => events.push(event), signal);
  return events;
}

describe("a live search's query", () => {
  it("is trimmed, and refused when empty, longer than 300 characters or holding control characters, with a sentence saying why", () => {
    expect(readQuery("  VPs of Sales in fintech  ")).toEqual({ ok: true, query: "VPs of Sales in fintech" });
    expect(readQuery("   ")).toEqual({ ok: false, message: "Type a search first." });
    expect(readQuery(undefined)).toEqual({ ok: false, message: "Type a search first." });
    expect(readQuery("a".repeat(300))).toMatchObject({ ok: true });
    expect(readQuery("a".repeat(301))).toEqual({ ok: false, message: "A search can be at most 300 characters long; this one has 301." });
    for (const text of ["VPs\nof Sales", "VPs\u0000", "VPs \u001b[31m"]) {
      expect(readQuery(text)).toEqual({ ok: false, message: "A search must be plain text on one line." });
    }
  });
});

describe("opening an access link", () => {
  it("records when a working link was first and last opened, and nothing for one that does not work", async () => {
    const { owner, live, key, close } = await setUp();
    const opened = () => owner.selectFrom("live.access_key").select(["first_opened_at", "last_opened_at"]).executeTakeFirstOrThrow();

    expect(await openLink(live, "a".repeat(43))).toBe(false);
    expect(await opened()).toEqual({ first_opened_at: null, last_opened_at: null });
    expect(await openLink(live, key)).toBe(true);
    const first = await opened();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await openLink(live, key)).toBe(true);
    const second = await opened();
    await revokeAccessKey(owner, "test-a");
    expect(await openLink(live, key)).toBe(false);

    expect(first.first_opened_at).toBeInstanceOf(Date);
    expect(second.first_opened_at).toEqual(first.first_opened_at);
    expect(second.last_opened_at?.getTime()).toBeGreaterThan(first.last_opened_at?.getTime() ?? Infinity);
    expect(await opened()).toEqual(second);
    await close();
  });
});

describe("opening a live search", () => {
  it("refuses no key, an unknown key and a revoked key on the server, the last two in the same words, and logs nothing", async () => {
    const { owner, live, key, close } = await setUp();
    await revokeAccessKey(owner, "test-a");

    expect(await openLiveSearch(live, undefined, QUERY)).toEqual({
      ok: false,
      status: 401,
      message: "Live search needs an invite link. The examples below work for everyone.",
    });
    const unknown = await openLiveSearch(live, "a".repeat(43), QUERY);
    const revoked = await openLiveSearch(live, key, QUERY);
    expect(unknown).toEqual({ ok: false, status: 403, message: NOT_WORKING });
    expect(revoked).toEqual(unknown);
    expect(await searchLog(owner)).toEqual([]);
    await close();
  });

  it("refuses a query it cannot take before checking the key", async () => {
    const { live, close } = await setUp();

    expect(await openLiveSearch(live, "a".repeat(43), "x".repeat(301))).toEqual({
      ok: false,
      status: 400,
      message: "A search can be at most 300 characters long; this one has 301.",
    });
    await close();
  });

  it("refuses a key's searches past its daily limit, counted from midnight UTC", async () => {
    const { owner, live, key, deps, close } = await setUp();
    await owner.updateTable("live.access_key").set({ daily_limit: 2 }).execute();
    await search(deps, key);
    await owner.updateTable("live.search").set({ started_at: sql<Date>`date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' - interval '1 second'` }).execute();
    await search(deps, key);
    await search(deps, key);

    expect(await openLiveSearch(live, key, QUERY)).toEqual({
      ok: false,
      status: 429,
      message: "This invite link has run all of its searches for today. It can search again after midnight UTC.",
    });
    expect((await searchLog(owner)).map((row) => row.outcome)).toEqual(["done", "done", "done"]);
    await close();
  });

  it("counts a key's refusals in one row per day and reason, so trying again and again adds no rows", async () => {
    const { owner, live, key, deps, close } = await setUp();
    await owner.updateTable("live.access_key").set({ daily_limit: 1 }).execute();
    await search(deps, key);

    for (let i = 0; i < 30; i++) expect(await openLiveSearch(live, key, QUERY)).toMatchObject({ ok: false, status: 429 });

    expect(await searchLog(owner)).toHaveLength(1);
    expect(await owner.selectFrom("live.refusal").select(["reason", "count"]).execute()).toEqual([{ reason: "link_day", count: 30 }]);
    await close();
  });

  it("holds the daily limit when several searches start at the same moment", async () => {
    const { owner, live, key, close } = await setUp();
    await owner.updateTable("live.access_key").set({ daily_limit: 3 }).execute();

    const opened = await Promise.all(Array.from({ length: 6 }, () => openLiveSearch(live, key, QUERY)));

    expect(opened.filter((attempt) => attempt.ok)).toHaveLength(3);
    expect(opened.filter((attempt) => !attempt.ok && attempt.status === 429)).toHaveLength(3);
    await close();
  });

  it("refuses a key's fourth search while three still run, saying an earlier one may still be finishing, and takes it once one ends", async () => {
    const { live, key, deps, close } = await setUp();
    const first = await openLiveSearch(live, key, QUERY);
    await openLiveSearch(live, key, QUERY);
    await openLiveSearch(live, key, QUERY);

    const fourth = await openLiveSearch(live, key, QUERY);
    expect(fourth).toEqual({ ok: false, ...REFUSALS.link_at_once });
    expect(REFUSALS.link_at_once.message).toMatch(/left or reloaded/);
    if (!first.ok) throw new Error(first.message);
    await runLiveSearch(deps, first.search, () => {}, new AbortController().signal);
    expect(await openLiveSearch(live, key, QUERY)).toMatchObject({ ok: true });
    await close();
  });

  it("stops counting a search as running the moment its visitor leaves, before its calls in flight finish", async () => {
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = fakeAnthropic();
    const anthropic = async (body: string) => {
      if (typeof z.object({ system: z.unknown() }).parse(JSON.parse(body)).system !== "string") await released;
      return answer(body);
    };
    const { owner, live, key, deps, close } = await setUp({ anthropic });
    const visitor = new AbortController();
    const left = await openLiveSearch(live, key, QUERY);
    await openLiveSearch(live, key, QUERY);
    await openLiveSearch(live, key, QUERY);
    if (!left.ok) throw new Error(left.message);

    const running = runLiveSearch(deps, left.search, (event) => event.stage === "people" && visitor.abort(), visitor.signal);
    await vi.waitFor(async () => expect((await searchLog(owner))[0]?.left_at).toBeInstanceOf(Date));

    expect(await openLiveSearch(live, key, QUERY)).toMatchObject({ ok: true });
    release();
    await running;
    const [logged] = await searchLog(owner);
    expect(logged?.outcome).toBe("left");
    expect(logged?.latency_ms).toBeNull();
    expect(logged?.waited_ms).toBeCloseTo((logged?.left_at?.getTime() ?? Number.NaN) - (logged?.started_at.getTime() ?? Number.NaN), -1);
    await close();
  });
});

describe("a link's searches for the day", () => {
  it("count a search the visitor ran or left, but not one that failed on the site's side, the parsing call's included", async () => {
    let failing: "parse" | "embed" | null = "parse";
    const anthropic = fakeAnthropic((body) =>
      failing === "parse" && typeof z.object({ system: z.unknown() }).parse(JSON.parse(body)).system === "string"
        ? new Response("overloaded", { status: 400 })
        : null,
    );
    const voyageAnswer = (url: string) => (failing === "embed" && url.endsWith("/embeddings") ? new Response("upstream down", { status: 400 }) : null);
    const { owner, live, key, deps, close } = await setUp({ anthropic, voyageAnswer });
    await owner.updateTable("live.access_key").set({ daily_limit: 1 }).execute();

    expect((await search(deps, key)).at(-1)?.stage).toBe("failed");
    failing = "embed";
    expect((await search(deps, key)).at(-1)?.stage).toBe("failed");
    failing = null;
    const visitor = new AbortController();
    const opened = await openLiveSearch(live, key, QUERY);
    if (!opened.ok) throw new Error(opened.message);
    await runLiveSearch(deps, opened.search, (event) => event.stage === "criteria" && visitor.abort(), visitor.signal);

    expect(await openLiveSearch(live, key, QUERY)).toEqual({ ok: false, ...REFUSALS.link_day });
    expect((await searchLog(owner)).map((row) => row.outcome)).toEqual(["failed", "failed", "left"]);
    await close();
  });
});

describe("live search's budgets", () => {
  it("starts a search only if a whole search fits in today's budget, and says so before anything is spent", async () => {
    const { owner, live, key, requests, close } = await setUp();
    const limits = await readLimits(owner);
    await spend(owner, LIVE_SEARCH_JOB, limits.day_usd - limits.search_usd + 0.01);
    const before = requests.length;

    expect(await openLiveSearch(live, key, QUERY)).toEqual({ ok: false, ...REFUSALS.live_day });
    expect(requests.length).toBe(before);
    expect(await searchLog(owner)).toEqual([]);
    await close();
  });

  it("says the total is used up, promising nothing for later, when live search's budget in all or Anthropic's cap has no room for a search", async () => {
    const { owner, live, key, close } = await setUp();
    const limits = await readLimits(owner);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);

    await spend(owner, LIVE_SEARCH_JOB, limits.total_usd - limits.search_usd + 0.01, yesterday);
    expect(await openLiveSearch(live, key, QUERY)).toEqual({ ok: false, ...REFUSALS.live_total });
    await owner.deleteFrom("spend").execute();
    await spend(owner, "bench", limits.anthropic_cap_usd - limits.search_usd + 0.01, yesterday);
    expect(await openLiveSearch(live, key, QUERY)).toEqual({ ok: false, ...REFUSALS.live_total });
    expect(REFUSALS.live_total.message).not.toMatch(/again|later|tomorrow|midnight/i);
    await close();
  });

  it("keeps room for every search still running, and tells a search that would not fit beside them that live search is busy", async () => {
    const { owner, live, key, close } = await setUp();
    const otherKey = await createAccessKey(owner, "test-b", DEFAULT_DAILY_SEARCHES);
    const limits = await readLimits(owner);
    await spend(owner, LIVE_SEARCH_JOB, limits.day_usd - 2 * limits.search_usd + 0.01);

    expect(await openLiveSearch(live, key, QUERY)).toMatchObject({ ok: true });
    expect(await openLiveSearch(live, otherKey, QUERY)).toEqual({ ok: false, ...REFUSALS.live_busy });
    expect(await owner.selectFrom("live.refusal").select(["reason", "count"]).execute()).toEqual([{ reason: "live_busy", count: 1 }]);
    await close();
  });

  it("gives a new key the default number of searches a day, which the page reads for the key", async () => {
    const { owner, live, key, close } = await setUp();
    await createAccessKey(owner, "test-b", 3);

    expect(await linkDailySearches(live, key)).toBe(DEFAULT_DAILY_SEARCHES);
    expect(await owner.selectFrom("live.access_key").select(["label", "daily_limit"]).orderBy("id").execute()).toEqual([
      { label: "test-a", daily_limit: DEFAULT_DAILY_SEARCHES },
      { label: "test-b", daily_limit: 3 },
    ]);
    await revokeAccessKey(owner, "test-a");
    expect(await linkDailySearches(live, key)).toBeNull();
    await close();
  });
});

describe("running a live search", () => {
  it("streams the criteria, the people found, each person's check as it ends, then the result with its time and cost, and logs the search", async () => {
    const { owner, key, deps, close } = await setUp();

    const events = await search(deps, key);

    expect(events.map((event) => event.stage)).toEqual(["criteria", "people", "check", "check", "check", "check", "done"]);
    const [criteria, people] = events;
    const done = events.at(-1);
    expect(criteria).toEqual({ stage: "criteria", criteria: [{ kind: "structured", field: "industry", value: ["fintech"], mustHave: true }] });
    if (people?.stage !== "people" || done?.stage !== "done") throw new Error("The stages came out of order");
    // Vector ranks everyone with an embedded chunk, so all four people of the fixture are found.
    expect(people.people.map((person) => person.name).toSorted()).toEqual(["Amara Okafor", "Lars Jensen", "Mei Tanaka", "Rosa Silva"]);
    expect(people.people.find((person) => person.name === "Mei Tanaka")?.headline).toBe("CTO at Ochre Works");
    expect(done.detail.checked.map((person) => person.outcome)).toEqual(["checked", "checked", "checked", "checked"]);
    const checks = events.flatMap((event) => (event.stage === "check" ? [event.check] : []));
    expect(checks.map((check) => check.personId).toSorted()).toEqual(people.people.map((person) => person.personId).toSorted());
    for (const check of checks) {
      const final = done.detail.checked.find((person) => person.personId === check.personId);
      expect(final).toMatchObject({ outcome: check.outcome, results: check.results, passesMustHaves: check.passesMustHaves });
    }
    const costUsd = done.usage.reduce((sum, call) => sum + call.costUsd, 0);
    expect(costUsd).toBeGreaterThan(0);

    const [logged] = await searchLog(owner);
    expect(logged).toMatchObject({ label: "test-a", query: QUERY, outcome: "done" });
    expect(logged?.finished_at?.getTime()).toBeGreaterThanOrEqual(logged?.started_at.getTime() ?? Infinity);
    expect(logged?.latency_ms).toBe(done.latencyMs);
    expect(logged?.waited_ms).toBeGreaterThanOrEqual(done.latencyMs);
    expect(logged?.cost_usd).toBeCloseTo(costUsd, 12);
    expect(logged?.cost_usd).toBeCloseTo(await jobSpentUsd(owner, LIVE_SEARCH_JOB), 12);
    await close();
  });

  it("checks the top 50 people, the fixed review, however many it finds, 25 at a time", async () => {
    let inFlight = 0;
    let most = 0;
    const answer = fakeAnthropic();
    const anthropic = async (body: string) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return answer(body);
    };
    const { key, deps, close } = await setUp({ anthropic, firm: generateFirm({ seed: 1, size: 60, briefs: [] }) });

    const events = await search(deps, key);

    const done = events.at(-1);
    if (done?.stage !== "done") throw new Error("The search did not finish");
    expect(done.detail.lanes.notes.length).toBeGreaterThan(50);
    expect(done.detail.checked).toHaveLength(50);
    expect(most).toBe(25);
    await close();
  });

  it("stops before its next paid call when the budget is used up while it runs, and says so plainly", async () => {
    const { owner, key, deps, requests, close } = await setUp();
    const opened = await openLiveSearch(deps.live, key, QUERY);
    if (!opened.ok) throw new Error(opened.message);
    await spend(owner, LIVE_SEARCH_JOB, (await readLimits(owner)).day_usd);
    const before = requests.length;
    const events: LiveEvent[] = [];

    await runLiveSearch(deps, opened.search, (event) => events.push(event), new AbortController().signal);

    expect(events).toEqual([
      { stage: "failed", message: "Live search reached its spending limit while this search ran, so it stopped. It does not count toward this link's searches." },
    ]);
    expect(requests.length).toBe(before);
    expect((await searchLog(owner)).map((row) => [row.outcome, row.cost_usd])).toEqual([["budget", 0]]);
    await close();
  });

  it("tells the visitor in a plain sentence when a provider fails part way, and logs what the search cost so far", async () => {
    const voyageAnswer = (url: string) => (url.endsWith("/embeddings") ? new Response("upstream says: secret detail", { status: 400 }) : null);
    const { owner, key, deps, close } = await setUp({ voyageAnswer });

    const events = await search(deps, key);

    expect(events.map((event) => event.stage)).toEqual(["criteria", "failed"]);
    expect(events[1]).toEqual({
      stage: "failed",
      message: "A service the search relies on failed, so the search stopped. It does not count toward this link's searches. Try again in a minute.",
    });
    expect(JSON.stringify(events)).not.toContain("secret detail");
    const [logged] = await searchLog(owner);
    expect(logged?.outcome).toBe("failed");
    expect(logged?.cost_usd).toBeGreaterThan(0);
    expect(logged?.cost_usd).toBeCloseTo(await jobSpentUsd(owner, LIVE_SEARCH_JOB), 12);
    await close();
  });

  it("logs a failed search as its id and the kind of error, with no words from the visitor or a provider", async () => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => lines.push(format(...args)));
    }
    const anthropic = fakeAnthropic((body) =>
      typeof z.object({ system: z.unknown() }).parse(JSON.parse(body)).system === "string" ? new Response(`upstream says: ${body}`, { status: 400 }) : null,
    );
    const voyageAnswer = (url: string) => (url.endsWith("/embeddings") ? new Response("upstream says: secret detail", { status: 400 }) : null);
    const parseFails = await setUp({ anthropic });
    const embedFails = await setUp({ voyageAnswer });

    try {
      await search(parseFails.deps, parseFails.key);
      await search(embedFails.deps, embedFails.key);
    } finally {
      vi.restoreAllMocks();
      await parseFails.close();
      await embedFails.close();
    }

    expect(lines).toEqual([expect.stringMatching(/^Live search \d+ ended failed: Error$/), expect.stringMatching(/^Live search \d+ ended failed: Error$/)]);
  });

  it("shows a person whose check got no answer as not checked, and finishes the search", async () => {
    const anthropic = fakeAnthropic((body) => {
      // What Node's fetch throws when the connection drops before the reply.
      if (body.includes("Person: Mei Tanaka")) throw new TypeError("fetch failed");
      return null;
    });
    const { key, deps, close } = await setUp({ anthropic });

    const done = (await search(deps, key)).at(-1);

    if (done?.stage !== "done") throw new Error("The search did not finish");
    expect(done.detail.checked.map((person) => person.outcome).toSorted()).toEqual(["checked", "checked", "checked", "failed"]);
    await close();
  });

  it("starts no new paid call once the visitor leaves, and logs the search as stopped", async () => {
    const { owner, key, deps, requests, close } = await setUp();
    const visitor = new AbortController();
    const opened = await openLiveSearch(deps.live, key, QUERY);
    if (!opened.ok) throw new Error(opened.message);
    let checksAsked = 0;

    await runLiveSearch(
      deps,
      opened.search,
      (event) => {
        if (event.stage === "people") {
          checksAsked = requests.length;
          visitor.abort();
        }
      },
      visitor.signal,
    );

    expect(requests.length).toBe(checksAsked);
    expect((await searchLog(owner)).map((row) => row.outcome)).toEqual(["left"]);
    await close();
  });
});
