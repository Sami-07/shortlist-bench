import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import type { Database, PipelineDatabase } from "./db";
import { embedChunks } from "./embed";
import type { PersonFacts } from "./facts";
import { writeFirm, type Firm } from "./firm";
import type { VisiblePerson } from "./firm-visible";
import { FUNNEL_SETTINGS, funnel } from "./funnel";
import { queryParser, QueryParseError, type Criterion, type QueryParser } from "./funnel-criteria";
import { search } from "./pipelines";
import { openTestDatabases } from "./test-database";
import { fixture } from "./test-firm";
import { fakeVoyage } from "./test-voyage";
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
      .values({ person_id: 6, kind: "note", note_seq: 1, body: "Nadia Haddad · Director of Sales · note · 2026\nNow VP Sales at Ferro Shield, a cybersecurity company." })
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
    expect(result.criteria).toEqual(pastSeat);
  });

  it("drops someone whose seat falls outside the year range from the structured lane", async () => {
    const result = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat) });

    expect(result.lanes?.structured).toContain(3);
    expect(result.lanes?.structured).not.toContain(5);
  });

  it("keeps people whose title or company details do not match in the structured lane, ranked lower", async () => {
    const result = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat) });

    // Mei Tanaka matches every criterion. Lars Jensen is Head of Engineering, read as VP, at a fintech
    // whose stage the record lacks. Tomas Novak is a Director at a Series D+ fintech.
    expect(result.lanes?.structured).toEqual([3, 2, 7]);
    expect(ids(result.people)).toContain(7);
  });

  it("keeps a seat that overlaps any one of several year ranges, and none between them", async () => {
    const twoYears: Criterion[] = [
      { kind: "structured", field: "years", value: ["2011-2011", "2024-2024"], mustHave: true },
      { kind: "structured", field: "industry", value: ["fintech"], mustHave: true },
    ];

    const result = await search(pipeline, { pipeline: "funnel", query: "fintech people in 2011 or 2024", limit: 10 }, { voyage, parse: parsingAs(twoYears) });

    // Ivo Petrov was at a fintech in 2011 and Lars Jensen in 2024; Mei Tanaka and Tomas Novak only in between.
    expect(result.lanes?.structured.toSorted()).toEqual([2, 5]);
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

    expect(result.lanes?.structured).toEqual([]);
    expect(result.lanes?.notes).toContain(6);
    expect(result.people[0]?.personId).toBe(6);
  });

  it("reranks only the top of the pool, both depths set in the funnel's settings", async () => {
    const settings = { ...FUNNEL_SETTINGS, poolSize: 4, rerankDepth: 2 };

    const found = await funnel(pipeline, { query: PAST_SEAT_QUERY, limit: 10, people: null }, { voyage, parse: parsingAs(pastSeat), clock: () => performance.now() }, settings);

    expect(found.people).toHaveLength(4);
    const rerank = found.calls.filter((call) => call.model === "rerank-3");
    expect(rerank).toHaveLength(1);
    expect(rerank[0]?.inputTokens).toBeGreaterThan(0);
    expect(found.reranked).toBe(2);
  });

  it("reports the parse, embedding and rerank calls with their cost, and its latency", async () => {
    const result = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage, parse: parsingAs(pastSeat) });

    expect(result.usage.calls.map((call) => call.model).toSorted()).toEqual(["claude-haiku-5-5", "rerank-3", "voyage-4"]);
    expect(result.usage.costUsd).toBeCloseTo(result.usage.calls.reduce((sum, call) => sum + call.costUsd, 0), 12);
    expect(result.latencyMs).toBeGreaterThan(0);
  });

  it("times the slower branch less its own excluded wait, so a rate-limit wait in one hides no time in the other", async () => {
    let clock = 0;
    // Parsing takes 3000 ms. The embedding waits 4000 ms for the rate limit, then takes 500 ms. The rerank takes 200 ms.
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
      rerank: async (query, documents) => {
        const reranked = await voyage.rerank(query, documents);
        clock += 200;
        return { ...reranked, calls: reranked.calls.map((call) => ({ ...call, excludedMs: 0 })) };
      },
    };

    const result = await search(pipeline, { pipeline: "funnel", query: PAST_SEAT_QUERY, limit: 10 }, { voyage: timedVoyage, parse, clock: () => clock });

    expect(result.latencyMs).toBe(3000 + 200);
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
});
