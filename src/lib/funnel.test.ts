import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import type { Database, PipelineDatabase } from "./db";
import { embedChunks } from "./embed";
import type { PersonFacts } from "./facts";
import { writeFirm, type Firm } from "./firm";
import type { VisiblePerson } from "./firm-visible";
import { CHECK_SETTINGS, type CheckPages, type CriteriaChecker, type PersonCheck } from "./criteria-check";
import { checkRequestsHash, fullFunnel, REVIEWS, reviewDone, type Review } from "./full-funnel";
import { FUNNEL_SETTINGS, funnel, mergeLanes } from "./funnel";
import { queryParser, QueryParseError, type Criterion, type QueryParser } from "./funnel-criteria";
import { HIVE_CHECK_SETTINGS, hiveChecker } from "./judge-hive";
import { NOTES_MODEL, openHive } from "./notes-hive";
import { search } from "./pipelines";
import { openTestDatabases } from "../test-helpers/test-database";
import { fixture } from "../test-helpers/test-firm";
import { fakeHive } from "../test-helpers/test-hive";
import { fakeVoyage } from "../test-helpers/test-voyage";
import { readRecords, type VisibleRecord } from "./visible-record";
import { voyageClient, type Voyage } from "./voyage";

const facts = (id: number, seats: PersonFacts["seats"]): PersonFacts => ({
  id,
  seats,
  location: "Chicago",
  relocatesTo: [],
  availability: "open",
  payFromK: 300,
  wantsNext: { function: "Sales", level: "VP" },
  candidacies: [],
});
const visible = (id: number, name: string, workHistory: VisiblePerson["workHistory"]): VisiblePerson => {
  const current = workHistory.at(-1);
  return { id, name, headline: `${current?.title} at company ${current?.companyId}`, location: "Chicago", workHistory, pastSearches: [] };
};

// The test fixture plus three people. Ivo Petrov was VP Engineering at the Series B fintech Kestrel
// Labs, but from 2010 to 2014. Nadia Haddad's profile is stale: it still shows her Director of
// Sales job at Umber Digital, and only a note says she is now VP Sales at a cybersecurity company.
// Tomas Novak was Director of Engineering at Sable Pay, a Series D+ fintech, from 2018 to 2023.
const firm: Firm = {
  ...fixture,
  companies: [
    ...fixture.companies,
    { id: 5, industry: "fintech", stage: "Series D+", ownership: "venture-backed", revenue: "$100-500M", headcount: "501 to 1,000", hq: "Chicago" },
  ],
  people: [
    ...fixture.people,
    facts(5, [
      { function: "Engineering", level: "VP", companyId: 1, startYear: 2010, endYear: 2014 },
      { function: "Engineering", level: "Director", companyId: 4, startYear: 2014, endYear: null },
    ]),
    facts(6, [{ function: "Sales", level: "Director", companyId: 4, startYear: 2019, endYear: null }]),
    facts(7, [{ function: "Engineering", level: "Director", companyId: 5, startYear: 2018, endYear: 2023 }]),
  ],
  notePlans: [...fixture.notePlans, [], [], []],
  visible: {
    ...fixture.visible,
    companies: [
      ...fixture.visible.companies,
      { id: 5, name: "Sable Pay", industry: "fintech", stage: "Series D+", ownership: "venture-backed", revenue: "$100-500M", headcount: "501 to 1,000", hq: "Chicago" },
    ],
    people: [
      ...fixture.visible.people,
      visible(5, "Ivo Petrov", [
        { companyId: 1, title: "VP Engineering", startYear: 2010, endYear: 2014 },
        { companyId: 4, title: "Director of Engineering", startYear: 2014, endYear: null },
      ]),
      visible(6, "Nadia Haddad", [{ companyId: 4, title: "Director of Sales", startYear: 2019, endYear: null }]),
      visible(7, "Tomas Novak", [{ companyId: 5, title: "Director of Engineering", startYear: 2018, endYear: 2023 }]),
    ],
  },
};

const PAST_SEAT_QUERY = "VP Engineering at a Series B fintech, 2019 to 2022";
const pastSeat: Criterion[] = [
  { kind: "structured", field: "years", value: ["2019-2022"], mustHave: true },
  { kind: "structured", field: "function", value: ["Engineering"], mustHave: true },
  { kind: "structured", field: "level", value: ["VP"], mustHave: true },
  { kind: "structured", field: "industry", value: ["fintech"], mustHave: true },
  { kind: "structured", field: "funding_stage", value: ["Series B"], mustHave: true },
];

// Stands in for Claude at the parser's own interface, answering with the criteria a test gives.
const parsingAs = (criteria: Criterion[]): QueryParser => async () => ({
  criteria,
  call: { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 150, costUsd: 0.000275, latencyMs: 900, excludedMs: 5 },
});

describe("the funnel", () => {
  let owner: Kysely<Database>;
  let pipeline: Kysely<PipelineDatabase>;
  let voyage: Voyage;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ owner, pipeline, close } = await openTestDatabases());
    await writeFirm(owner, firm, BRIEFS);
    await owner
      .insertInto("visible.chunk")
      .values({ person_id: 6, kind: "note", note_seq: 1, body: "Nadia Haddad · Director of Sales · note · 2026-02-11\nNow VP Sales at Ferro Shield, a cybersecurity company." })
      .execute();
    const job = { name: "test", budgetUsd: 1, log: () => {} };
    voyage = voyageClient({ fetch: fakeVoyage().fetch, apiKey: "test-key", ledger: owner, job, tier: "1" });
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
  });
  afterEach(async () => {
    await close();
  });

  const ids = (people: { personId: number }[]) => people.map((person) => person.personId);

  it("finds someone who held a past seat in the time window and has since moved on", async () => {
    const result = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat) });

    expect(result.people[0]?.personId).toBe(3);
    expect(result.detail?.criteria).toEqual(pastSeat);
  });

  it("drops someone whose seat falls outside the year range from the structured lane", async () => {
    const result = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat) });

    expect(result.detail?.lanes.structured).toContain(3);
    expect(result.detail?.lanes.structured).not.toContain(5);
  });

  it("keeps people whose title or company details do not match in the structured lane, ranked lower", async () => {
    const result = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat) });

    // Mei Tanaka matches every criterion. Lars Jensen is Head of Engineering, read as VP, at a fintech
    // whose stage the record lacks. Tomas Novak is a Director at a Series D+ fintech.
    expect(result.detail?.lanes.structured).toEqual([3, 2, 7]);
    expect(ids(result.people)).toContain(7);
  });

  it("reads a newer job from a note that names a company the CRM holds, as a current seat of the structured lane", async () => {
    await owner.insertInto("visible.company").values({ id: 6, name: "Wren Freight", industry: "logistics", stage: null, ownership: "private-equity-backed", revenue: null, headcount: "200 to 500", hq: "Denver" }).execute();
    await owner
      .insertInto("visible.chunk")
      .values({ person_id: 4, kind: "note", note_seq: 1, body: "Rosa Silva · Director of Marketing · note · 2026-03-02\nNew job: VP Marketing at Wren Freight, since 2025." })
      .execute();
    const currentSeat: Criterion[] = [
      { kind: "structured", field: "years", value: ["current"], mustHave: true },
      { kind: "structured", field: "function", value: ["Marketing"], mustHave: true },
      { kind: "structured", field: "level", value: ["VP"], mustHave: true },
      { kind: "structured", field: "industry", value: ["logistics"], mustHave: true },
    ];
    const pastWindow: Criterion[] = [{ kind: "structured", field: "years", value: ["2015-2018"], mustHave: true }, ...currentSeat.slice(1)];

    const now = await search(pipeline, { pipeline: "funnel", query: "VP Marketing at a logistics company", limit: 10 }, { voyage, parse: parsingAs(currentSeat) });
    const then = await search(pipeline, { pipeline: "funnel", query: "VP Marketing at a logistics company", limit: 10 }, { voyage, parse: parsingAs(pastWindow) });

    // Her profile still shows Director of Marketing at a martech company; only the note and Wren
    // Freight's record say she is a VP at a logistics company. A note's job is a current one.
    expect(now.detail?.lanes.structured).toEqual([4]);
    expect(then.detail?.lanes.structured).toEqual([]);
  });

  it("reads no seat from a note about a past search the firm ran for a company, which did not place the person", async () => {
    await owner.insertInto("visible.company").values({ id: 6, name: "Wren Freight", industry: "logistics", stage: null, ownership: "private-equity-backed", revenue: null, headcount: "200 to 500", hq: "Denver" }).execute();
    await owner
      .insertInto("visible.chunk")
      .values([
        { person_id: 4, kind: "note", note_seq: 1, body: "Rosa Silva · Director of Marketing · note · 2024-03-02\nShe was a candidate in the VP Marketing search our firm ran for Wren Freight in 2024." },
        { person_id: 4, kind: "past_search", body: "Rosa Silva · Director of Marketing · past search · 2024\nWren Freight – VP Marketing (2024): interviewed, not placed: compensation" },
      ])
      .execute();
    const currentSeat: Criterion[] = [
      { kind: "structured", field: "function", value: ["Marketing"], mustHave: true },
      { kind: "structured", field: "industry", value: ["logistics"], mustHave: true },
    ];

    const result = await search(pipeline, { pipeline: "funnel", query: "VP Marketing at a logistics company", limit: 10 }, { voyage, parse: parsingAs(currentSeat) });

    expect(result.detail?.lanes.structured).toEqual([]);
  });

  it("reads no seat from a note that holds every word of a company's name but not the name", async () => {
    await owner.insertInto("visible.company").values({ id: 6, name: "Wren Freight", industry: "logistics", stage: null, ownership: "private-equity-backed", revenue: null, headcount: "200 to 500", hq: "Denver" }).execute();
    await owner
      .insertInto("visible.chunk")
      .values({ person_id: 4, kind: "note", note_seq: 1, body: "Rosa Silva · Director of Marketing · note · 2026-03-02\nNew job: VP Marketing at Wren, a freight startup, since 2025." })
      .execute();
    const currentSeat: Criterion[] = [
      { kind: "structured", field: "function", value: ["Marketing"], mustHave: true },
      { kind: "structured", field: "industry", value: ["logistics"], mustHave: true },
    ];

    const result = await search(pipeline, { pipeline: "funnel", query: "VP Marketing at a logistics company", limit: 10 }, { voyage, parse: parsingAs(currentSeat) });

    expect(result.detail?.lanes.structured).toEqual([]);
  });

  it("keeps a seat that overlaps any one of several year ranges, and none between them", async () => {
    const twoYears: Criterion[] = [
      { kind: "structured", field: "years", value: ["2011-2011", "2024-2024"], mustHave: true },
      { kind: "structured", field: "industry", value: ["fintech"], mustHave: true },
    ];

    const result = await search(pipeline, { pipeline: "funnel", query: "fintech people in 2011 or 2024", limit: 10 }, { voyage, parse: parsingAs(twoYears) });

    // Ivo Petrov was at a fintech in 2011 and Lars Jensen in 2024; Mei Tanaka and Tomas Novak only in between.
    expect(result.detail?.lanes.structured.toSorted()).toEqual([2, 5]);
  });

  it("rescues a stale profile through the notes lane, which ignores the hard filters", async () => {
    const currentSeat: Criterion[] = [
      { kind: "structured", field: "years", value: ["current"], mustHave: true },
      { kind: "structured", field: "function", value: ["Sales"], mustHave: true },
      { kind: "structured", field: "level", value: ["VP"], mustHave: true },
      { kind: "structured", field: "industry", value: ["cybersecurity"], mustHave: true },
    ];
    const query = "VP Sales at a cybersecurity company now";

    const result = await search(pipeline, { pipeline: "funnel", query, limit: 10 }, { voyage, parse: parsingAs(currentSeat) });

    expect(result.detail?.lanes.structured).toEqual([]);
    expect(result.detail?.lanes.notes).toContain(6);
    expect(result.people[0]?.personId).toBe(6);
  });

  it("searches the notes lane as Vector does, without Keyword", async () => {
    // A note sharing Keyword's stems with the query ("engineers", "fintechs") makes Hybrid's order differ from Vector's.
    await owner
      .insertInto("visible.chunk")
      .values({ person_id: 1, kind: "note", note_seq: 1, body: "Amara Okafor · VP Sales · note · 2026-02-11\nShe led engineers building payment systems for fintechs." })
      .execute();
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const vector = await search(pipeline, { pipeline: "vector", query: PAST_SEAT_QUERY, limit: 10 }, { voyage });
    const hybrid = await search(pipeline, { pipeline: "hybrid", query: PAST_SEAT_QUERY, limit: 10 }, { voyage });

    const result = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat) });

    expect(ids(hybrid.people)).not.toEqual(ids(vector.people));
    expect(result.detail?.lanes.notes).toEqual(ids(vector.people));
  });

  it("keeps only people with a past-search entry when a past search is a must-have", async () => {
    await owner
      .insertInto("visible.chunk")
      .values({ person_id: 2, kind: "past_search", note_seq: null, body: "Lars Jensen · Head of Engineering · past search · 2023\nKestrel Labs – CTO (2023): finalist, not placed" })
      .execute();
    await embedChunks({ db: owner, voyage, log: () => {} }, { personIds: null });
    const finalists: Criterion[] = [{ kind: "semantic", field: "past_search", value: ["finalist in a CTO search, not placed"], mustHave: true }];
    const preferred: Criterion[] = [{ kind: "semantic", field: "past_search", value: ["finalist in a CTO search, not placed"], mustHave: false }];

    const must = await search(pipeline, { pipeline: "funnel", query: "finalists for CTO we did not place", limit: 10 }, { voyage, parse: parsingAs(finalists) });
    const nice = await search(pipeline, { pipeline: "funnel", query: "finalists for CTO we did not place", limit: 10 }, { voyage, parse: parsingAs(preferred) });

    expect(ids(must.people)).toEqual([2]);
    expect(ids(nice.people).length).toBeGreaterThan(1);
  });

  it("hands on the whole pool in merged order, up to the pool's size, with no rerank", async () => {
    const settings = { ...FUNNEL_SETTINGS, poolSize: 4 };

    const found = await funnel(pipeline, { query: PAST_SEAT_QUERY, people: null }, { voyage, parse: parsingAs(pastSeat), clock: () => performance.now() }, settings);

    expect(found.people).toHaveLength(4);
    expect(found.people.map((person) => person.score)).toEqual(found.people.map((person) => person.score).toSorted((a, b) => b - a));
    expect(found.calls.map((call) => call.model).toSorted()).toEqual(["claude-haiku-5-5", "voyage-4"]);
  });

  it("reports the parse and embedding calls with their cost, and its latency", async () => {
    const result = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat) });

    expect(result.usage.calls.map((call) => call.model).toSorted()).toEqual(["claude-haiku-5-5", "voyage-4"]);
    expect(result.usage.costUsd).toBeCloseTo(result.usage.calls.reduce((sum, call) => sum + call.costUsd, 0), 12);
    expect(result.latencyMs).toBeGreaterThan(0);
  });

  it("times the slower branch less its own excluded wait, so a rate-limit wait in one hides no time in the other", async () => {
    let clock = 0;
    // Parsing takes 3000 ms. The embedding waits 4000 ms for the rate limit, then takes 500 ms.
    const parse: QueryParser = async (query) => {
      const parsed = await parsingAs([{ kind: "semantic", field: "relocation", value: ["Chicago"], mustHave: true }])(query);
      clock = 3000;
      return { ...parsed, call: { ...parsed.call, excludedMs: 0 } };
    };
    const timedVoyage: Voyage = {
      ...voyage,
      embed: async (texts, inputType) => {
        // With no seat criteria the structured lane makes no query, so the parsing branch has ended by now.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const embedded = await voyage.embed(texts, inputType);
        clock = 4500;
        return { ...embedded, call: { ...embedded.call, excludedMs: 4000 } };
      },
    };

    const result = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage: timedVoyage, parse, clock: () => clock });

    expect(result.latencyMs).toBe(3000);
  });

  const spendRows = () => owner.selectFrom("spend").select(["model", "settled_at"]).orderBy("id").execute();

  it("lets the notes branch finish and record its embedding before failing on a parse error", async () => {
    const failing: QueryParser = async (query) => {
      throw new QueryParseError(`Could not parse the query ${JSON.stringify(query)}`);
    };
    const slowVoyage: Voyage = {
      ...voyage,
      embed: async (texts, inputType) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return voyage.embed(texts, inputType);
      },
    };
    const before = await spendRows();

    await expect(search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage: slowVoyage, parse: failing })).rejects.toThrow(QueryParseError);

    const after = await spendRows();
    expect(after.slice(before.length)).toEqual([{ model: "voyage-4", settled_at: expect.any(Date) }]);
  });

  it("lets the parsing branch finish and record its Claude call before failing on an embedding error", async () => {
    const slowClaude: typeof globalThis.fetch = async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const criteria = pastSeat.map(({ field, value, mustHave }) => ({ field, value, must_have: mustHave }));
      const message = {
        content: [{ type: "text", text: JSON.stringify({ criteria }) }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1500, output_tokens: 200 },
      };
      return new Response(JSON.stringify(message), { status: 200, headers: { "content-type": "application/json" } });
    };
    const parse = queryParser({ fetch: slowClaude, apiKey: "test-key", ledger: owner, job: { name: "parse-test", budgetUsd: 1, log: () => {} } });
    const failingVoyage: Voyage = {
      ...voyage,
      embed: async () => {
        throw new Error("Voyage answered HTTP 500");
      },
    };
    const before = await spendRows();

    await expect(search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage: failingVoyage, parse })).rejects.toThrow(/HTTP 500/);

    const after = await spendRows();
    expect(after.slice(before.length)).toEqual([{ model: "claude-haiku-5-5", settled_at: expect.any(Date) }]);
  });

  it("needs a query parser", async () => {
    await expect(search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage })).rejects.toThrow(/needs a query parser/);
  });

  // Stands in for Claude at the checker's own interface: it passes the people given on every
  // criterion, refuses one person, and records what it was asked to read.
  const checkingAs = (passing: number[], refusing: number | null = null) => {
    const read: VisibleRecord[][] = [];
    const pages: (CheckPages | undefined)[] = [];
    const checker: CriteriaChecker = {
      settings: CHECK_SETTINGS.haiku,
      async check(_query, criteria, records, onCheck, page) {
        read.push(records);
        pages.push(page);
        const checks = records.map((record): PersonCheck => {
          if (record.personId === refusing) return { personId: record.personId, outcome: "refused", problem: "refused", results: [] };
          const pass = passing.includes(record.personId);
          return { personId: record.personId, outcome: "checked", problem: null, results: criteria.map(() => ({ pass, quote: null, source: null, partId: null, unproven: false })) };
        });
        checks.forEach((check) => onCheck?.(check));
        const call = { provider: "anthropic" as const, model: "claude-haiku-5-5", inputTokens: 3000, outputTokens: 400, costUsd: 0.0005, latencyMs: 2000, excludedMs: 0 };
        return { checks, calls: records.map(() => call), latencyMs: 2000 };
      },
    };
    return { checker, read, pages };
  };

  it("puts the checked people who pass every must-have first, then the rest, each in the funnel's order", async () => {
    const plain = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat) });
    const order = ids(plain.people);
    const [first, second, third] = order;
    if (first === undefined || second === undefined || third === undefined) throw new Error("The funnel found fewer than three people");
    const { checker, read } = checkingAs([third, second], first);

    const result = await search(
      pipeline,
      { pipeline: "full_funnel_haiku", query: PAST_SEAT_QUERY, limit: 10, review: REVIEWS.fixed },
      { voyage, parse: parsingAs(pastSeat), checkers: { full_funnel_haiku: checker } },
    );

    expect(ids(result.people)).toEqual([second, third, first, ...order.slice(3)]);
    expect(read[0]?.map((record) => record.personId)).toEqual(order);
    expect(result.detail?.checked.map((person) => [person.personId, person.rank, person.outcome, person.passesMustHaves])).toEqual([
      [first, 3, "refused", false],
      [second, 1, "checked", true],
      [third, 2, "checked", true],
      ...order.slice(3).map((id, i) => [id, i + 4, "checked", false]),
    ]);
    expect(result.usage.calls).toHaveLength(plain.usage.calls.length + order.length);
  });

  it("saves how long retrieval, reading the records and the check each took", async () => {
    const { checker } = checkingAs([]);

    const result = await search(
      pipeline,
      { pipeline: "full_funnel_haiku", query: PAST_SEAT_QUERY, limit: 10, review: REVIEWS.fixed },
      { voyage, parse: parsingAs(pastSeat), checkers: { full_funnel_haiku: checker } },
    );

    const timing = result.detail?.timing;
    expect(timing?.checkMs).toBe(2000);
    expect((timing?.retrievalMs ?? 0) + (timing?.readMs ?? 0) + (timing?.checkMs ?? 0)).toBe(result.latencyMs);
  });

  it("hands each person's check to the caller as it arrives", async () => {
    const { checker, read } = checkingAs([]);
    const arrived: number[] = [];

    await search(
      pipeline,
      { pipeline: "full_funnel_haiku", query: PAST_SEAT_QUERY, limit: 10, review: REVIEWS.fixed },
      { voyage, parse: parsingAs(pastSeat), checkers: { full_funnel_haiku: checker }, onCheck: (check) => arrived.push(check.personId) },
    );

    expect(arrived).toEqual(read[0]?.map((record) => record.personId));
    expect(arrived.length).toBeGreaterThan(0);
  });

  it("hands the checker, in one call, everyone the review can reach and the review's page size", async () => {
    const plain = await funnel(pipeline, { query: PAST_SEAT_QUERY, people: null }, { voyage, parse: parsingAs(pastSeat), clock: () => performance.now() });
    const { checker, read, pages } = checkingAs([]);
    const deps = { voyage, parse: parsingAs(pastSeat), checker, clock: () => performance.now() };

    const result = await fullFunnel(pipeline, { query: PAST_SEAT_QUERY, limit: 10, people: null }, deps, undefined, { pageSize: 2, emptyPages: 1, depth: 3 });

    expect(read.map((records) => records.map((record) => record.personId))).toEqual([ids(plain.people).slice(0, 3)]);
    expect(pages.map((page) => page?.size)).toEqual([2]);
    // Saved in its order, so people past where the review stopped can be checked later.
    expect(result.detail.reachable).toEqual(ids(plain.people).slice(0, 3));
  });

  it("says an adaptive review stopped at its limit only when people were still passing there", async () => {
    const plain = await funnel(pipeline, { query: PAST_SEAT_QUERY, people: null }, { voyage, parse: parsingAs(pastSeat), clock: () => performance.now() });
    const third = ids(plain.people)[2];
    if (third === undefined) throw new Error("The funnel found fewer than three people");
    const stoppedAtLimit = async (passing: number[], review: Review) => {
      const deps = { voyage, parse: parsingAs(pastSeat), checker: checkingAs(passing).checker, clock: () => performance.now() };
      return (await fullFunnel(pipeline, { query: PAST_SEAT_QUERY, limit: 10, people: null }, deps, undefined, review)).detail.stoppedAtLimit;
    };

    expect(await stoppedAtLimit([third], { pageSize: 1, emptyPages: 2, depth: 3 })).toBe(true);
    // Its last two people failed, so it ended because people stopped passing.
    expect(await stoppedAtLimit([], { pageSize: 1, emptyPages: 2, depth: 3 })).toBe(false);
    // A fixed review always reads its number.
    expect(await stoppedAtLimit([third], { pageSize: 3, emptyPages: 1, depth: 3 })).toBe(false);
  });

  it("ends a review once the last pageSize × emptyPages people the check judged all failed", () => {
    const review = { pageSize: 2, emptyPages: 2, depth: 500 };
    const judged = (personId: number, pass: boolean): PersonCheck => ({
      personId,
      outcome: "checked",
      problem: null,
      results: pastSeat.map(() => ({ pass, quote: null, source: null, partId: null, unproven: false })),
    });
    const unanswered = (personId: number): PersonCheck => ({ personId, outcome: "failed", problem: "no answer: fetch failed", results: [] });

    expect(reviewDone(review, pastSeat, [judged(1, true), judged(2, false), judged(3, false), judged(4, false)])).toBe(false);
    expect(reviewDone(review, pastSeat, [judged(1, true), judged(2, false), judged(3, false), judged(4, false), judged(5, false)])).toBe(true);
    // People whose check got no answer were never judged, so they cannot end the review.
    expect(reviewDone(review, pastSeat, [judged(1, false), unanswered(2), unanswered(3), unanswered(4), judged(5, false)])).toBe(false);
  });

  it("checks on DeepSeek through Hive, putting those it passes first, and records each check's call and its spend", async () => {
    const plain = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat) });
    const hive = fakeHive((name) => name === "Ivo Petrov");
    const job = { name: "criteria-check-deepseek", budgetUsd: 1, log: () => {}, quiet: true };
    const opened = openHive({ db: owner, job, fetch: hive.fetch, apiKey: "test", requestsPerSecond: 1000, sleep: async () => {}, now: Date.now, log: () => {} });

    const result = await search(
      pipeline,
      { pipeline: "full_funnel_deepseek", query: PAST_SEAT_QUERY, limit: 10, review: REVIEWS.fixed },
      { voyage, parse: parsingAs(pastSeat), checkers: { full_funnel_deepseek: hiveChecker(opened, Date.now) } },
    );

    const order = ids(plain.people);
    expect(ids(result.people)).toEqual([5, ...order.filter((id) => id !== 5)]);
    expect(hive.asked).toHaveLength(order.length);
    expect(result.detail?.checked.map((person) => [person.personId, person.outcome, person.passesMustHaves])).toEqual(
      order.map((id) => [id, "checked", id === 5]),
    );
    const checks = result.usage.calls.filter((call) => call.provider === "deepseek");
    expect(checks.map((call) => [call.model, call.personId])).toEqual(order.map((id) => [NOTES_MODEL, id]));
    expect(result.usage.costUsd).toBeCloseTo(result.usage.calls.reduce((sum, call) => sum + call.costUsd, 0), 12);
    const spent = await owner.selectFrom("spend").select(["cost_usd"]).where("job", "=", job.name).execute();
    expect(spent.reduce((sum, row) => sum + (row.cost_usd ?? 0), 0)).toBeCloseTo(checks.reduce((sum, call) => sum + call.costUsd, 0), 12);
    // The hash of what DeepSeek was sent, so a later step can tell whether it would send the same.
    const records = await readRecords(pipeline, order);
    const sent = order.map((id) => records.get(id)).filter((record) => record !== undefined);
    expect(result.detail?.requestsHash).toBe(checkRequestsHash(HIVE_CHECK_SETTINGS, PAST_SEAT_QUERY, pastSeat, sent));
  });

  it("needs a criteria checker for a full funnel", async () => {
    await expect(
      search(pipeline, { pipeline: "full_funnel_sonnet", query: PAST_SEAT_QUERY, limit: 10, review: REVIEWS.fixed }, { voyage, parse: parsingAs(pastSeat) }),
    ).rejects.toThrow(/needs a query parser and a criteria checker/);
  });

  it("needs a review for a full funnel, so no caller gets one it did not name", async () => {
    const { checker, read } = checkingAs([]);
    await expect(
      search(pipeline, { pipeline: "full_funnel_haiku", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat), checkers: { full_funnel_haiku: checker } }),
    ).rejects.toThrow("The Criteria search + AI check (Claude Haiku) pipeline needs a review for its criteria check");
    expect(read).toEqual([]);
  });
});

describe("the funnel's merge", () => {
  const settings = { ...FUNNEL_SETTINGS, mergeK: 60, structuredWeight: 2, poolSize: 10 };

  it("weighs a structured-lane place twice a notes-lane place, so the lane that matched the seat leads", () => {
    // Person 1 is first in the structured lane only, person 2 first in the notes lane only.
    const pool = mergeLanes([{ personId: 1, rank: 1 }], [2], settings);

    expect(pool.map((person) => person.personId)).toEqual([1, 2]);
    expect(pool[0]?.score).toBeCloseTo(2 / 61, 12);
    expect(pool[1]?.score).toBeCloseTo(1 / 61, 12);
  });

  it("keeps the pool to its size", () => {
    const pool = mergeLanes([], [1, 2, 3, 4], { ...settings, poolSize: 3 });

    expect(pool.map((person) => person.personId)).toEqual([1, 2, 3]);
  });
});
