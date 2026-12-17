import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "./db";
import { queryParser, QueryParseError } from "./funnel-criteria";
import { openTestDatabase } from "../test-helpers/test-database";

// A reply in the shape the Messages API returned for Claude Haiku 5.5 with structured outputs:
// an empty thinking block, then the JSON as text.
const reply = (criteria: unknown, stopReason = "end_turn") =>
  new Response(
    JSON.stringify({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "text", text: JSON.stringify({ criteria }) },
      ],
      stop_reason: stopReason,
      usage: { input_tokens: 1500, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

describe("the query parser", () => {
  let db: Kysely<Database>;
  beforeEach(async () => {
    db = await openTestDatabase();
  });
  afterEach(async () => {
    await db.destroy();
  });

  const job = { name: "parse-test", budgetUsd: 1, log: () => {} };
  const parserAnswering = (response: () => Response) => {
    const sent: { headers: Headers; body: Record<string, unknown> }[] = [];
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      sent.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      return response();
    };
    return { parse: queryParser({ fetch, apiKey: "test-key", ledger: db, job }), sent };
  };

  it("turns a query into validated criteria, each with a kind, field, value and must-have flag", async () => {
    const { parse, sent } = parserAnswering(() =>
      reply([
        { field: "years", value: ["2014-2016"], must_have: true },
        { field: "function", value: ["product"], must_have: true },
        { field: "level", value: ["VP", "SVP"], must_have: true },
        { field: "industry", value: ["Proptech"], must_have: true },
        { field: "funding_stage", value: ["Series A"], must_have: false },
        { field: "relocation", value: ["Toronto"], must_have: true },
      ]),
    );

    const { criteria, call } = await parse("former heads of product at proptech startups, 2014 to 2016, ideally Series A, would move to Toronto");

    expect(criteria).toEqual([
      { kind: "structured", field: "years", value: ["2014-2016"], mustHave: true },
      { kind: "structured", field: "function", value: ["Product"], mustHave: true },
      { kind: "structured", field: "level", value: ["VP", "SVP"], mustHave: true },
      { kind: "structured", field: "industry", value: ["proptech"], mustHave: true },
      { kind: "structured", field: "funding_stage", value: ["Series A"], mustHave: false },
      { kind: "semantic", field: "relocation", value: ["Toronto"], mustHave: true },
    ]);
    expect(call).toMatchObject({ provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 1500, outputTokens: 200 });
    expect(call.costUsd).toBeCloseTo((1500 * 0.1 + 200 * 0.5) / 1e6, 12);
    const spend = await db.selectFrom("spend").select(["job", "cost_usd"]).execute();
    expect(spend).toEqual([{ job: "parse-test", cost_usd: call.costUsd }]);

    const request = sent[0];
    expect(request?.headers.get("anthropic-version")).toBe("2026-10-21");
    expect(request?.body).toMatchObject({
      model: "claude-haiku-5-5",
      output_config: { effort: "low", format: { type: "json_schema" } },
    });
    expect(request?.body).not.toHaveProperty("temperature");
    expect(JSON.stringify(request?.body.messages)).toContain("former heads of product at proptech startups");
  });

  it.each([
    ["a year range that runs backwards", () => reply([{ field: "years", value: ["2022-2019"], must_have: true }]), /2022-2019/],
    ["a value outside a field's list", () => reply([{ field: "industry", value: ["space tourism"], must_have: true }]), /space tourism/],
    ["no criteria", () => reply([]), /no criteria/],
    ["a reply cut off at the token limit", () => reply([], "max_tokens"), /max_tokens/],
    ["a refusal", () => reply([], "refusal"), /refusal/],
  ])("fails clearly on %s, naming the query", async (_case, response, reason) => {
    const { parse } = parserAnswering(response);

    const parsing = parse("ex-CMOs of martech companies");

    await expect(parsing).rejects.toThrow(QueryParseError);
    await expect(parsing).rejects.toThrow(/ex-CMOs of martech companies/);
    await expect(parsing).rejects.toThrow(reason);
  });

  it.each([
    ["an HTTP error", () => new Response("{}", { status: 400 }), /HTTP 400/],
    ["a response that is not a message", () => new Response("<html>", { status: 200 }), /not a message/],
  ])("treats %s from the API as the provider's failure, not the query's", async (_case, response, reason) => {
    const { parse } = parserAnswering(response);

    const parsing = parse("ex-CMOs of martech companies");

    await expect(parsing).rejects.not.toThrow(QueryParseError);
    await expect(parsing).rejects.toThrow(reason);
  });
});
