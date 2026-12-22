import { startActiveObservation, startObservation } from "@langfuse/tracing";
import { z } from "zod";
import { FIRM_YEAR } from "./facts";
import type { Criterion } from "./funnel-criteria";
import type { HiveCheckSettings } from "./judge-hive";
import { ANTHROPIC_VERSION, LostRequestError, sendWithRetry } from "./http";
import { anthropicCostUsd, anthropicUsageDetails, type AnthropicModel } from "./prices";
import type { CheckOutcome, CriterionResult } from "./search-detail";
import { reserveSpend, settleSpend, type Job, type Ledger, type ProviderCall } from "./spend";
import { matchQuote } from "./quote";
import { passesMustHaves } from "./review-rule";
import { renderRecord, type VisibleRecord } from "./visible-record";

// The criteria check: a model reads one person's visible record and says, for each criterion,
// pass or fail with a quote from the record. Live calls and the batch API send the same request
// (checkRequest) and read the reply the same way (readCheckReply).

// The model, effort and thinking a check runs with. A run saves them with its settings.
export const CheckSettings = z
  .object({
    model: z.enum(["claude-haiku-5-5", "claude-sonnet-5-5"]),
    effort: z.enum(["low", "medium", "high"]),
    // adaptive lets the model think first; between_tools turns thinking off.
    thinking: z.enum(["adaptive", "between_tools"]),
    // Thinking counts toward this.
    maxTokens: z.number().int().positive(),
  })
  // The thinking docs: "Only Claude Sonnet 5.5 accepts between_tools"; any other model answers 400.
  .refine((settings) => settings.thinking !== "between_tools" || settings.model === "claude-sonnet-5-5", {
    message: "between_tools thinking runs only on Claude Sonnet 5.5",
  });
export type CheckSettings = z.infer<typeof CheckSettings>;

// maxTokens is the most a reply may use, and what the spend ledger reserves for it. Measured in
// December 2026: Haiku's longest of about 1,000 replies was 2,643 tokens, Sonnet's longest of 79
// was 692 (Sonnet rarely thinks here, but has fewer replies measured, so a wider margin). The
// slowest output seen, about 170 tokens a second on Haiku and 94 on Sonnet, writes either limit
// in about 30 seconds, well inside the request timeout.
export const CHECK_SETTINGS = {
  haiku: { model: "claude-haiku-5-5", effort: "medium", thinking: "adaptive", maxTokens: 5_000 },
  sonnet: { model: "claude-sonnet-5-5", effort: "medium", thinking: "adaptive", maxTokens: 3_000 },
} as const satisfies Record<string, CheckSettings>;

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
// Structured outputs add a system prompt of their own, of unpublished size, to every request.
export const SCHEMA_PROMPT_ALLOWANCE = 2_000;
const CALL_TIMEOUT_MS = 120_000;
const MAX_RETRIES = 6;
// Live checks of one search run this many at a time unless the caller says otherwise. The account
// also limits requests in flight across the whole organisation, a limit its rate-limit headers do
// not show: on 2026-12-17, 50 Haiku checks at 16 or 24 at a time drew no 429, at 32 or 50 they drew
// 41 to 52 ("Number of concurrent requests ... exceeded your organization's limit"), and with 20 in
// flight, 5 of 20 more got through: the limit is 25. 20 takes the same three rounds for 50 people
// as 24, with more room for other jobs on the account. A 429 is waited out with backoff.
const CONCURRENCY = 20;

export const INSTRUCTIONS = `You check one person in an executive search firm's own candidate database against a recruiter's search. The search has been split into numbered criteria. You read the person's visible record and decide, for each criterion, whether the record shows that the person meets it. The current year is ${FIRM_YEAR}.

The record comes in parts, each under a label in square brackets:
- [profile]: the CRM's headline, location and work history. Each job gives its title, company, the company's details as the CRM records them, and its years; "present" means the job had not ended when the profile was last updated. Profiles go stale: a newer job can be missing.
- [note N]: a recruiter's note or call summary, with the date it was written. Notes are informal and put facts in their own words.
- [past search N]: one entry from the firm's own past searches: the role and the client company the search was for, its year, how far the person got (contacted, screened, interviewed, shortlisted, finalist or placed) and, if they were not placed, why.
- [company N]: the CRM's record of a company named in a note or past search: its industry, funding stage, ownership, revenue, head count and headquarters. A detail the record leaves out is unknown.

Judge as a careful recruiter would:
- A newer note beats an older note and the profile on the same fact: a new job replaces the old one, a new pay figure the old figure. A note that says nothing about something leaves what older parts say about it standing; being happy where they are does not take back a willingness to move.
- Jobs come from the profile's work history and from notes that say the person holds or held a job. When a note gives a job the profile does not have, such as "new job: ... since 2024", that is the person's current job, and the profile's last job ended when it began. Use the company records to learn about a company a note names. The job a person wants next is not a job they hold.
- The criteria about years, function, level, industry, funding stage, ownership, revenue, head count and headquarters all describe one job. Judge them together against one job: the job that meets every one of them marked must-have, or, if no job does, the job that comes closest. Someone who was a VP in one job and worked in fintech in another is not a VP at a fintech.
- years: a job meets a range of years when it was held at any time within it, even in part; a job from 2015 to 2018 meets "2017-2020". "current" means the job the person holds now.
- Job titles come in many forms. Read them as a recruiter does: "VP, Eng" is a VP of Engineering, "Head of" a function is a VP, "Sr." is Senior, and a chief officer is C-level. A chief title gives the function too: CTO is Engineering, CPO Product, CRO Sales, CMO Marketing, CFO Finance, CCO Customer Success.
- A company detail meets a criterion only when the company's record or a note states it.
- past_search: reaching a stage includes going further, so a finalist was also interviewed. Not placed means the person was not placed in that same search. The search's role must be of a level and function the criterion names: an SVP Product search is not a VP Product search. The role a past search was for describes that search, not the person's own job.
- would move to: the notes say the person would move to that place. Living there already is not moving there.
- Any other criterion, such as where the person would move, how actively they are looking, their expected pay or the job they want next, is judged on what the notes say about the person, read for its meaning rather than its exact words.
- A criterion passes only when the record shows it. When the record says nothing about it, it fails.

For every criterion, by its number, give the label of the part you relied on, such as "note 2", and a quote copied exactly from that part: from a few words to one sentence, continuous, with nothing left out, changed or added. For a pass, quote the words that show it. For a fail, quote what goes against it, or leave the source and the quote empty when the record says nothing about it.`;

const CHECK_SCHEMA = {
  type: "object",
  properties: {
    checks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          criterion: { type: "integer" },
          source: { type: "string" },
          quote: { type: "string" },
          pass: { type: "boolean" },
        },
        required: ["criterion", "source", "quote", "pass"],
        additionalProperties: false,
      },
    },
  },
  required: ["checks"],
  additionalProperties: false,
};

const FIELD_NAMES: Record<Criterion["field"], string> = {
  years: "years",
  function: "function",
  level: "level",
  industry: "industry",
  funding_stage: "funding stage",
  ownership: "ownership",
  revenue: "revenue",
  headcount: "head count",
  headquarters: "headquarters",
  relocation: "would move to",
  availability: "availability",
  pay: "expected pay",
  next_role: "job wanted next",
  past_search: "past_search",
  other: "other",
};

// The search and its numbered criteria. It is the same for everyone a search checks, so it is
// cached after the instructions, which are the same for every search.
export function criteriaText(query: string, criteria: Criterion[]): string {
  const lines = criteria.map(
    (criterion, i) => `${i + 1}. ${FIELD_NAMES[criterion.field]}: ${criterion.value.join(" or ")} (${criterion.mustHave ? "must-have" : "preferred"})`,
  );
  return `The search: ${JSON.stringify(query)}\n\nIts criteria:\n${lines.join("\n")}`;
}

export type CheckRequest = ReturnType<typeof checkRequest>;

// The request for one person, the same for a live call and the batch API. The instructions and the
// criteria each end in a cache breakpoint, so only the person's record is read at the full price.
export function checkRequest(settings: CheckSettings, query: string, criteria: Criterion[], record: VisibleRecord) {
  return {
    model: settings.model,
    max_tokens: settings.maxTokens,
    thinking: { type: settings.thinking },
    output_config: { effort: settings.effort, format: { type: "json_schema", schema: CHECK_SCHEMA } },
    system: [
      { type: "text", text: INSTRUCTIONS, cache_control: { type: "ephemeral" } },
      { type: "text", text: criteriaText(query, criteria), cache_control: { type: "ephemeral" } },
    ],
    messages: [{ role: "user", content: renderRecord(record) }],
  };
}

// The most a request can cost. A token is never shorter than one byte, so the request's bytes
// bound its input tokens, priced as cache writes, the dearest input.
export function maxCheckCostUsd(settings: CheckSettings, request: CheckRequest, mode: "standard" | "batch"): number {
  const inputBound = Buffer.byteLength(JSON.stringify(request), "utf8") + SCHEMA_PROMPT_ALLOWANCE;
  return anthropicCostUsd(settings.model, { input_tokens: 0, cache_creation_input_tokens: inputBound, output_tokens: settings.maxTokens }, mode);
}

export const MessageReply = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  stop_reason: z.string().nullable(),
  stop_details: z.object({ category: z.string().nullish(), explanation: z.string().nullish() }).nullish(),
  usage: z.object({
    input_tokens: z.number(),
    output_tokens: z.number(),
    cache_creation_input_tokens: z.number().nullish(),
    cache_read_input_tokens: z.number().nullish(),
  }),
});
export type MessageReply = z.infer<typeof MessageReply>;

const CheckReply = z.object({
  checks: z.array(z.object({ criterion: z.number(), source: z.string(), quote: z.string(), pass: z.boolean() })),
});

export type PersonCheck = { personId: number; outcome: CheckOutcome; problem: string | null; results: CriterionResult[] };

// Reads the model's reply about one person. A refusal, a reply cut off at its token limit, or one
// that does not judge every criterion exactly once is reported and passes nothing. A pass whose
// quote is not in the record becomes a fail marked unproven, keeping the quote to show what the
// model claimed. A fail keeps its quote only when the quote is in the record.
export function readCheckReply(message: Omit<MessageReply, "usage">, criteria: Criterion[], record: VisibleRecord): PersonCheck {
  const failed = (outcome: CheckOutcome, problem: string): PersonCheck => ({ personId: record.personId, outcome, problem, results: [] });
  if (message.stop_reason === "refusal") {
    const details = message.stop_details;
    return failed("refused", `refused${details?.category ? ` (${details.category})` : ""}${details?.explanation ? `: ${details.explanation}` : ""}`);
  }
  if (message.stop_reason === "max_tokens") return failed("cut_off", "the reply reached its token limit");
  if (message.stop_reason !== "end_turn") return failed("failed", `the model stopped with ${message.stop_reason ?? "no reason"}`);
  const reply = CheckReply.safeParse(safeJson(message.content.find((block) => block.type === "text")?.text ?? ""));
  if (!reply.success) return failed("failed", "the reply is not a list of checks");

  const results: CriterionResult[] = [];
  for (const [i] of criteria.entries()) {
    const answers = reply.data.checks.filter((check) => check.criterion === i + 1);
    const answer = answers[0];
    if (!answer || answers.length > 1) return failed("failed", `the reply judges criterion ${i + 1} ${answers.length} times`);
    const quote = answer.quote.trim() === "" ? null : answer.quote.trim();
    const match = quote === null ? null : matchQuote(quote, record.parts, answer.source.trim());
    const part = record.parts.find((candidate) => candidate.id === match?.partId) ?? null;
    if (part) results.push({ pass: answer.pass, quote, source: part.evidence, partId: part.id, unproven: false });
    else if (answer.pass) results.push({ pass: false, quote, source: null, partId: null, unproven: true });
    else results.push({ pass: false, quote: null, source: null, partId: null, unproven: false });
  }
  if (reply.data.checks.length !== criteria.length) return failed("failed", `the reply has ${reply.data.checks.length} checks for ${criteria.length} criteria`);
  return { personId: record.personId, outcome: "checked", problem: null, results };
}

export type CheckRun = { checks: PersonCheck[]; calls: ProviderCall[]; latencyMs: number };
// How to read the people: in pages of size, one page after another, stopping after the page once
// done(every check so far, in order) is true. Left out, everyone is one page.
export type CheckPages = { size: number; done: (checks: PersonCheck[]) => boolean };
export type CriteriaChecker = {
  // A Claude checker's settings, or the DeepSeek checker's on Hive (src/lib/judge-hive.ts).
  settings: CheckSettings | HiveCheckSettings;
  // Checks the people in the order given, page by page, returning a check for every one it reached
  // in that order, and hands each check to onCheck as soon as it is done, so a live search can show
  // people as their checks finish.
  check: (
    query: string,
    criteria: Criterion[],
    records: VisibleRecord[],
    onCheck?: (check: PersonCheck) => void,
    pages?: CheckPages,
  ) => Promise<CheckRun>;
};
export type LiveCheckerDeps = {
  fetch: typeof globalThis.fetch;
  apiKey: string;
  ledger: Ledger;
  job: Job;
  settings: CheckSettings;
  // How many checks run at a time; CONCURRENCY when left out.
  concurrency?: number;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

// Checks people with live calls, the people of a page several at a time.
//
// Each page is reserved in the spend ledger before its first call, at every call's most, and settled
// at the real cost once its calls end, before the next page is reserved. A page the budget cannot
// cover stops the stage before any of that page's calls, and is thrown: reserving a whole adaptive
// review up front would hold up to 1,000 people's most for a search that reads about 190. A call
// that got no readable answer counts at its most, since whether it was billed cannot be told.
//
// A request that got no answer is reported in that person's check and the stage goes on. Anything
// else, such as an error answer from the API, which would come again for everyone, or a bug, stops
// new calls, lets those in flight finish, and is thrown.
//
// When the job's signal fires, such as when a live search's visitor leaves, no new call starts;
// calls in flight finish, their page is settled, and the signal's reason is thrown.
//
// A page's latency is its slowest worker's, each less the 429 waits of its own calls, since a
// worker's calls run one after another; the pages' latencies add up. Every time is read from one clock.
export function liveChecker(deps: LiveCheckerDeps): CriteriaChecker {
  const { settings } = deps;
  const clock = deps.clock ?? (() => performance.now());
  return {
    settings,
    check: (query, criteria, records, onCheck, pages = { size: records.length, done: () => false }) =>
      startActiveObservation("criteria-check", async (stage) => {
        stage.update({ input: { criteria, people: records.length } });
        if (records.length === 0) return { checks: [], calls: [], latencyMs: 0 };
        const requests = records.map((record) => checkRequest(settings, query, criteria, record));
        const maxCosts = requests.map((request) => maxCheckCostUsd(settings, request, "standard"));

        const checks = new Map<number, PersonCheck>();
        const calls: ProviderCall[] = [];
        let pageCostUsd = 0;
        let stoppedBy: unknown = null;
        let next = 0;
        let pageEnd = 0;
        const worker = async () => {
          const started = clock();
          let excludedMs = 0;
          while (stoppedBy === null && next < pageEnd && !deps.job.signal?.aborted) {
            const i = next++;
            const record = records[i];
            const request = requests[i];
            const maxCostUsd = maxCosts[i];
            if (record === undefined || request === undefined || maxCostUsd === undefined) throw new Error(`No request for person number ${i}`);
            const generation = startObservation(
              "check-person",
              {
                model: settings.model,
                modelParameters: { max_tokens: settings.maxTokens, effort: settings.effort, thinking: settings.thinking },
                input: { system: request.system, messages: request.messages },
                metadata: { personId: record.personId },
              },
              { asType: "generation" },
            );
            const callStarted = clock();
            let check: PersonCheck;
            try {
              const { message, latencyMs } = await sendCheck(deps, clock, request);
              const callCostUsd = anthropicCostUsd(settings.model, message.usage, "standard");
              pageCostUsd += callCostUsd;
              const call = {
                ...usageCall(settings.model, message.usage, callCostUsd, latencyMs),
                excludedMs: clock() - callStarted - latencyMs,
                personId: record.personId,
              };
              calls.push(call);
              excludedMs += call.excludedMs;
              check = readCheckReply(message, criteria, record);
              generation.update({
                output: message.content.find((block) => block.type === "text")?.text ?? "",
                usageDetails: anthropicUsageDetails(message.usage),
                costDetails: { total: callCostUsd },
                metadata: { outcome: check.outcome },
              });
            } catch (error) {
              pageCostUsd += maxCostUsd;
              if (!(error instanceof LostRequestError)) {
                generation.update({ level: "ERROR", statusMessage: error instanceof Error ? error.message : "Unknown error" });
                stoppedBy ??= error;
                break;
              }
              excludedMs += clock() - callStarted - error.latencyMs;
              const problem = `no answer: ${error.message}`;
              check = { personId: record.personId, outcome: "failed", problem, results: [] };
              generation.update({ level: "ERROR", statusMessage: problem, metadata: { outcome: check.outcome } });
            } finally {
              generation.end();
            }
            checks.set(record.personId, check);
            try {
              onCheck?.(check);
            } catch (error) {
              stoppedBy ??= error;
            }
          }
          return clock() - started - excludedMs;
        };
        const reached = () =>
          records.slice(0, pageEnd).map((record) => {
            const check = checks.get(record.personId);
            if (!check) throw new Error(`Person ${record.personId} was not checked`);
            return check;
          });
        let latencyMs = 0;
        while (pageEnd < records.length) {
          const pageStart = pageEnd;
          pageEnd = Math.min(pageEnd + pages.size, records.length);
          const pageMostUsd = maxCosts.slice(pageStart, pageEnd).reduce((sum, cost) => sum + cost, 0);
          const ledgerSpec = { provider: "anthropic" as const, model: settings.model, maxCostUsd: pageMostUsd };
          const reservationId = await reserveSpend(deps.ledger, deps.job, ledgerSpec);
          pageCostUsd = 0;
          const workerLatencies = await Promise.all(Array.from({ length: Math.min(deps.concurrency ?? CONCURRENCY, pageEnd - next) }, worker));
          await settleSpend(deps.ledger, deps.job, ledgerSpec, reservationId, pageCostUsd);
          latencyMs += Math.max(...workerLatencies);
          if (stoppedBy !== null || deps.job.signal?.aborted || pages.done(reached())) break;
        }
        if (stoppedBy !== null) throw stoppedBy;
        deps.job.signal?.throwIfAborted();
        const checked = reached();
        stage.update({ output: { checked: checked.length, passed: checked.filter((check) => passesMustHaves(criteria, check)).length } });
        return { checks: checked, calls, latencyMs };
      }),
  };
}

// Sends one person's check and returns the model's message and the call's latency, less the 429
// waits. Throws LostRequestError when the request got no answer, and an error for any answer that
// is not a message.
async function sendCheck(deps: LiveCheckerDeps, clock: () => number, request: CheckRequest): Promise<{ message: MessageReply; latencyMs: number }> {
  const headers = { "x-api-key": deps.apiKey, "anthropic-version": ANTHROPIC_VERSION };
  const posted = clock();
  const response = await sendWithRetry(deps.fetch, ANTHROPIC_URL, headers, JSON.stringify(request), {
    retries: MAX_RETRIES,
    retryOn: (status) => status === 429 || status >= 500,
    timeoutMs: CALL_TIMEOUT_MS,
    sleep: deps.sleep,
    now: clock,
  });
  const latencyMs = clock() - posted - response.rateLimitedMs;
  if (response.status !== 200) throw new Error(`The Anthropic API answered HTTP ${response.status}: ${response.text.slice(0, 300)}`);
  const parsed = MessageReply.safeParse(safeJson(response.text));
  if (!parsed.success) throw new Error("The Anthropic API's response is not a message");
  return { message: parsed.data, latencyMs };
}

// A call's tokens and cost as the search reports them, with its cache reads and writes, which
// show whether the cached instructions were used.
export function usageCall(model: AnthropicModel, usage: MessageReply["usage"], costUsd: number, latencyMs: number): ProviderCall {
  const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
  return {
    provider: "anthropic",
    model,
    inputTokens: usage.input_tokens + cacheReadTokens + cacheWriteTokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens,
    cacheWriteTokens,
    costUsd,
    latencyMs,
    excludedMs: 0,
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
