import { startActiveObservation } from "@langfuse/tracing";
import { z } from "zod";
import {
  AVAILABILITIES,
  FIRM_YEAR,
  FUNCTIONS,
  HEADCOUNT_BANDS,
  INDUSTRIES,
  LEVELS,
  OWNERSHIPS,
  REVENUE_BANDS,
  STAGES,
} from "./facts";
import { ANTHROPIC_VERSION, sendWithRetry } from "./http";
import { anthropicCostUsd, anthropicUsageDetails } from "./prices";
import { paidCall, type Job, type Ledger, type ProviderCall } from "./spend";

export const PARSE_MODEL = "claude-haiku-5-5";
// Reading a sentence into a fixed list of fields needs little thought, and a live search waits on it.
export const PARSE_EFFORT = "low";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
// Thinking counts toward this, so it leaves room for that and a long list of criteria.
const MAX_REPLY_TOKENS = 4_000;
// Structured outputs add a system prompt of their own, of unpublished size, to every request.
const SCHEMA_PROMPT_ALLOWANCE = 2_000;
const CALL_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;

// Every field a criterion can have. Structured fields describe the one seat a query is about and can
// be checked against work-history rows and company records; semantic fields live only in the text
// of notes and past-search lines. A field with a list takes only values from it.
const FIELDS = {
  years: { kind: "structured", values: null },
  function: { kind: "structured", values: FUNCTIONS },
  level: { kind: "structured", values: LEVELS },
  industry: { kind: "structured", values: INDUSTRIES },
  funding_stage: { kind: "structured", values: STAGES },
  ownership: { kind: "structured", values: OWNERSHIPS },
  revenue: { kind: "structured", values: REVENUE_BANDS },
  headcount: { kind: "structured", values: HEADCOUNT_BANDS },
  headquarters: { kind: "structured", values: null },
  relocation: { kind: "semantic", values: null },
  availability: { kind: "semantic", values: AVAILABILITIES },
  pay: { kind: "semantic", values: null },
  next_role: { kind: "semantic", values: null },
  past_search: { kind: "semantic", values: null },
  other: { kind: "semantic", values: null },
} as const satisfies Record<string, { kind: "structured" | "semantic"; values: readonly string[] | null }>;

export type CriterionField = keyof typeof FIELDS;
const FIELD_NAMES = Object.keys(FIELDS).filter((name): name is CriterionField => name in FIELDS);

// One condition of a query. value lists what the query accepts: a person meets the criterion with
// any one of them, as "VP or SVP". A years value is "current" or a range such as "2019-2022".
// A zod schema, because a search saves its criteria and the site reads them back.
export const Criterion = z.object({
  kind: z.enum(["structured", "semantic"]),
  field: z.enum(FIELD_NAMES),
  value: z.array(z.string()),
  mustHave: z.boolean(),
});
export type Criterion = z.infer<typeof Criterion>;

export type QueryParser = (query: string) => Promise<{ criteria: Criterion[]; call: ProviderCall }>;
export type QueryParserDeps = { fetch: typeof globalThis.fetch; apiKey: string; ledger: Ledger; job: Job };

// The query could not be turned into criteria, so the search cannot run.
export class QueryParseError extends Error {
  override name = "QueryParseError";
}

const YEARS = /^(current|(\d{4})-(\d{4}))$/;

// One shape for every field. A shape per field, so that only a field's own values fit it, makes a
// grammar the API refuses as too large, so the values are checked in code (readCriterion).
const CRITERIA_SCHEMA = {
  type: "object",
  properties: {
    criteria: {
      type: "array",
      items: {
        type: "object",
        properties: {
          field: { type: "string", enum: FIELD_NAMES },
          value: { type: "array", items: { type: "string" } },
          must_have: { type: "boolean" },
        },
        required: ["field", "value", "must_have"],
        additionalProperties: false,
      },
    },
  },
  required: ["criteria"],
  additionalProperties: false,
};

const list = (values: readonly string[]) => values.join(", ");

const INSTRUCTIONS = `You turn a recruiter's search of their firm's own candidate database into criteria. The database holds executives' profiles (work history with job titles, companies and years, and each company's industry, funding stage, ownership, revenue band, head count and headquarters), recruiters' notes, and the firm's past searches with how far each candidate got. The current year is ${FIRM_YEAR}.

List every condition the search states, and nothing it does not state. Each criterion has a field, a value and must_have. The value is a list: a person meets the criterion with any one of its items. must_have is false only when the search marks the condition as a preference, as with "ideally", "preferably" or "a plus".

The fields years, function, level, industry, funding_stage, ownership, revenue, headcount and headquarters all describe one seat: the job the search is about.
- years: when the person held that seat. "current" when the search is about a job held now: present tense, "currently", "now", or no time at all. One or more ranges "A-B" when it gives years: "between A and B" and "from A to B" are A-B; "in A" is A-A; years that are not next to each other are separate ranges, so "in A or B" is A-A and B-B; "since A" is A-${FIRM_YEAR}; "before A" is 1980 to the year before A. Leave years out when the seat is in the past and no years are given, as in "former CTOs".
- function: one of ${list(FUNCTIONS)}. A CTO is Engineering, a CPO Product, a CRO Sales, a CMO Marketing, a CFO Finance, a chief customer officer Customer Success.
- level: any of ${list(LEVELS)}. Every chief officer is C-level. "VP" alone is VP. "Directors" are Director and Senior Director. "Head of" a function is VP and SVP. A leader is VP, SVP and C-level.
- industry: one of ${list(INDUSTRIES)}.
- funding_stage: one of ${list(STAGES)}.
- ownership: one of ${list(OWNERSHIPS)}. PE-backed is private-equity-backed and VC-backed is venture-backed.
- revenue: every band the search's range covers, from ${list(REVENUE_BANDS)}.
- headcount: every band the search's range covers, from ${list(HEADCOUNT_BANDS)}.
- headquarters: the city of the company's headquarters.

Other fields:
- relocation: the places the person would move to, as the search names them.
- availability: one of ${list(AVAILABILITIES)}, only when the search says how actively the person is looking for a new job. Being open to moving somewhere is relocation, not availability.
- pay: the pay the person expects, in the search's words.
- next_role: the job the person wants next, as a level and a function, such as "C-level Product".
- past_search: one candidacy in the firm's own past searches, as one phrase: the kind of search, how far the person got (contacted, screened, interviewed, shortlisted, finalist or placed, where reaching a stage includes going further), whether they were placed, and why not when the search says. With no kind of search given, any past search counts. The seat a past search was filling describes that search, not the person's own job: write it only in past_search, and use the seat fields only for the person's own job. A condition that the person has no such candidacy, such as never having been contacted by the firm, is not a candidacy: write it as other.
- other: anything else the search requires, in its words.

Write each condition once, and do not add conditions the search does not state.

Example search: "former heads of product at proptech startups some time between 2014 and 2016, ideally Series A, who would relocate to Toronto"
Criteria: ${JSON.stringify([
  { field: "years", value: ["2014-2016"], must_have: true },
  { field: "function", value: ["Product"], must_have: true },
  { field: "level", value: ["VP", "SVP"], must_have: true },
  { field: "industry", value: ["proptech"], must_have: true },
  { field: "funding_stage", value: ["Series A"], must_have: false },
  { field: "relocation", value: ["Toronto"], must_have: true },
])}

Example search: "insurtech finance directors we screened before but lost on timing"
Criteria: ${JSON.stringify([
  { field: "years", value: ["current"], must_have: true },
  { field: "function", value: ["Finance"], must_have: true },
  { field: "level", value: ["Director", "Senior Director"], must_have: true },
  { field: "industry", value: ["insurtech"], must_have: true },
  { field: "past_search", value: ["screened or further in any past search, not placed, because of timing"], must_have: true },
])}`;

const MessageReply = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  stop_reason: z.string().nullable(),
  usage: z.object({
    input_tokens: z.number(),
    output_tokens: z.number(),
    cache_creation_input_tokens: z.number().nullish(),
    cache_read_input_tokens: z.number().nullish(),
  }),
});
const CriteriaReply = z.object({
  criteria: z.array(z.object({ field: z.string(), value: z.array(z.string()), must_have: z.boolean() })),
});

// Parses a query with Claude Haiku 5.5 through the spend ledger. A reply that cannot be used or a
// refusal throws QueryParseError, which names the query and the reason. An error answer from the
// API, or a response that is not a message, is the provider's failure, not the query's, so it
// throws a plain Error.
export function queryParser(deps: QueryParserDeps): QueryParser {
  return (query) =>
    startActiveObservation(
      "parse-query",
      async (generation) => {
        const messages = [{ role: "user", content: `Search: ${JSON.stringify(query)}` }];
        generation.update({ model: PARSE_MODEL, modelParameters: { max_tokens: MAX_REPLY_TOKENS, effort: PARSE_EFFORT }, input: { system: INSTRUCTIONS, messages } });
        const body = JSON.stringify({
          model: PARSE_MODEL,
          max_tokens: MAX_REPLY_TOKENS,
          output_config: { effort: PARSE_EFFORT, format: { type: "json_schema", schema: CRITERIA_SCHEMA } },
          system: INSTRUCTIONS,
          messages,
        });
        // A token is never shorter than one byte, so the request's bytes bound its input tokens.
        const inputBound = Buffer.byteLength(body, "utf8") + SCHEMA_PROMPT_ALLOWANCE;
        const maxCostUsd = anthropicCostUsd(PARSE_MODEL, { input_tokens: inputBound, output_tokens: MAX_REPLY_TOKENS }, "standard");
        const fail = (reason: string) => new QueryParseError(`Could not parse the query ${JSON.stringify(query)}: ${reason}`);

        const started = performance.now();
        // A request that fails throws inside the paid call, so it stays counted at its maximum cost.
        const ledgerSpec = { provider: "anthropic" as const, model: PARSE_MODEL, maxCostUsd };
        const { message, latencyMs, costUsd } = await paidCall(deps.ledger, deps.job, ledgerSpec, async () => {
          const posted = performance.now();
          const headers = { "x-api-key": deps.apiKey, "anthropic-version": ANTHROPIC_VERSION };
          const response = await sendWithRetry(deps.fetch, ANTHROPIC_URL, headers, body, {
            retries: MAX_RETRIES,
            retryOn: (status) => status === 429 || status >= 500,
            timeoutMs: CALL_TIMEOUT_MS,
          });
          const latencyMs = performance.now() - posted - response.rateLimitedMs;
          const failed = `Parsing the query ${JSON.stringify(query)} failed`;
          if (response.status !== 200) throw new Error(`${failed}: the API answered HTTP ${response.status}: ${response.text.slice(0, 300)}`);
          const parsed = MessageReply.safeParse(safeJson(response.text));
          if (!parsed.success) throw new Error(`${failed}: the API's response is not a message`);
          const costUsd = anthropicCostUsd(PARSE_MODEL, parsed.data.usage, "standard");
          return { value: { message: parsed.data, latencyMs, costUsd }, costUsd };
        });

        const { usage } = message;
        const call: ProviderCall = {
          provider: "anthropic",
          model: PARSE_MODEL,
          inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
          outputTokens: usage.output_tokens,
          costUsd,
          latencyMs,
          excludedMs: performance.now() - started - latencyMs,
        };
        const text = message.content.find((block) => block.type === "text")?.text ?? "";
        generation.update({ output: text, usageDetails: anthropicUsageDetails(usage), costDetails: { total: costUsd } });
        if (message.stop_reason !== "end_turn") throw fail(`the model stopped with ${message.stop_reason ?? "no reason"}`);
        const reply = CriteriaReply.safeParse(safeJson(text));
        if (!reply.success) throw fail("the reply is not a list of criteria");
        if (reply.data.criteria.length === 0) throw fail("the model found no criteria in it");
        const criteria = reply.data.criteria.map((item) => {
          const criterion = readCriterion(item);
          if (typeof criterion === "string") throw fail(criterion);
          return criterion;
        });
        return { criteria, call };
      },
      { asType: "generation" },
    );
}

// Checks one criterion from the model against its field, and writes listed values as the list
// writes them, since structured outputs do not guarantee the case of a listed value. Returns the
// problem when there is one.
function readCriterion(item: z.infer<typeof CriteriaReply>["criteria"][number]): Criterion | string {
  const field = FIELD_NAMES.find((name) => name === item.field);
  if (!field) return `unknown field ${JSON.stringify(item.field)}`;
  const value: string[] = [];
  for (const raw of item.value) {
    const written = raw.trim();
    const listed = FIELDS[field].values;
    const canonical = listed ? listed.find((option) => option.toLowerCase() === written.toLowerCase()) : written;
    if (!canonical) return `${JSON.stringify(written)} is not a value of ${field}`;
    if (field === "years" && !isYears(canonical)) {
      return `${JSON.stringify(written)} is not "current" or a range of years up to ${FIRM_YEAR}`;
    }
    value.push(canonical);
  }
  if (value.length === 0 || value.includes("")) return `${field} has no value`;
  return { kind: FIELDS[field].kind, field, value, mustHave: item.must_have };
}

function isYears(value: string): boolean {
  const match = YEARS.exec(value);
  if (!match) return false;
  if (match[1] === "current") return true;
  const from = Number(match[2]);
  const to = Number(match[3]);
  return from <= to && to <= FIRM_YEAR;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
