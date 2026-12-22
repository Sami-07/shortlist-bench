import { startActiveObservation } from "@langfuse/tracing";
import { z } from "zod";
import { LostRequestError, sendWithRetry, wait } from "./http";
import { voyageCostUsd, type VoyageModel } from "./prices";
import { paidCall, type Job, type Ledger, type ProviderCall } from "./spend";

export const EMBEDDING_MODEL = "voyage-4";
// Matches the halfvec(512) column in migration 0007; docs/providers.md says why 512.
const EMBEDDING_DIMENSIONS = 512;
export const RERANK_MODEL = "rerank-3";

// Requests and tokens per minute. With no payment method on the account Voyage allows 3 and
// 10,000, as its x-api-warning response header says; Usage Tier 1 allows 2,000 requests and 8M
// tokens for voyage-4, 2M for rerank-3. One pacer covers both models, so Tier 1 uses the lower.
export const VOYAGE_TIERS = {
  free: { requests: 3, tokens: 10_000 },
  "1": { requests: 2_000, tokens: 2_000_000 },
} as const;
export type VoyageTier = keyof typeof VOYAGE_TIERS;
export const isVoyageTier = (tier: string): tier is VoyageTier => Object.keys(VOYAGE_TIERS).includes(tier);

// Per-request limits from the API reference.
const MAX_EMBED_INPUTS = 1_000;
const MAX_EMBED_TOKENS = 320_000;
const MAX_RERANK_DOCUMENTS = 1_000;
const MAX_RERANK_TOKENS = 600_000;
// Measured on this firm's chunks: 3.06 bytes per token for profiles, 4.0 for past-search lines and
// 4.27 for notes. Requests are planned at the densest, rounded down, so they stay under a limit.
const BYTES_PER_TOKEN = 3;
// What one minute's tokens a single request may plan to use, leaving room for a denser text.
const REQUEST_SHARE_OF_MINUTE = 0.9;
// The reservation in the spend ledger assumes a token is at least one byte of text, as with Hive,
// plus this much per input for anything Voyage adds.
const TOKENS_ADDED_PER_INPUT = 8;
const REQUEST_TIMEOUT_MS = 60_000;
// A request that times out or loses its connection is sent again, up to this many times in all.
const REQUEST_ATTEMPTS = 3;
const MINUTE_MS = 60_000;
// Voyage's minute need not line up with ours, so a wait for the window runs this much longer.
const WINDOW_MARGIN_MS = 1_000;

export const estimateTokens = (text: string) => Math.ceil(Buffer.byteLength(text) / BYTES_PER_TOKEN);
const maxTokens = (texts: string[]) => texts.reduce((sum, text) => sum + Buffer.byteLength(text) + TOKENS_ADDED_PER_INPUT, 0);

export type Voyage = {
  tier: VoyageTier;
  // Splits texts into groups that each fit one embeddings request under the rate limit.
  embeddingBatches: <T>(items: T[], text: (item: T) => string) => T[][];
  embed: (texts: string[], inputType: "query" | "document") => Promise<{ embeddings: number[][]; call: ProviderCall }>;
  // A relevance score for each document, in the order given. Documents that do not fit one
  // request under the rate limit are scored over several; each score depends only on its document.
  rerank: (query: string, documents: string[]) => Promise<{ scores: number[]; calls: ProviderCall[] }>;
  // How many requests this client sent that got no answer, whether or not a later attempt did.
  lostRequests: () => number;
};

export type VoyageDeps = {
  fetch: typeof globalThis.fetch;
  apiKey: string;
  ledger: Ledger;
  job: Job;
  tier: VoyageTier;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const Embeddings = z.object({
  data: z.array(z.object({ embedding: z.array(z.number()), index: z.number() })),
  usage: z.object({ total_tokens: z.number() }),
});
const Rerank = z.object({
  data: z.array(z.object({ index: z.number(), relevance_score: z.number() })),
  usage: z.object({ total_tokens: z.number() }),
});

export function voyageClient({ fetch, apiKey, ledger, job, tier, sleep = wait, now = () => performance.now() }: VoyageDeps): Voyage {
  const limit = VOYAGE_TIERS[tier];
  let lostRequests = 0;
  const requestTokens = Math.floor(limit.tokens * REQUEST_SHARE_OF_MINUTE);

  // Requests sent in the last minute and their tokens, estimated until the reply gives the count.
  const sent: { at: number; tokens: number }[] = [];
  const pace = async (tokens: number) => {
    for (;;) {
      const at = now();
      while (sent[0] && sent[0].at <= at - MINUTE_MS) sent.shift();
      const used = sent.reduce((sum, entry) => sum + entry.tokens, 0);
      const oldest = sent[0];
      if (!oldest || (sent.length < limit.requests && used + tokens <= limit.tokens)) {
        const entry = { at, tokens };
        sent.push(entry);
        return entry;
      }
      await sleep(oldest.at + MINUTE_MS + WINDOW_MARGIN_MS - at);
    }
  };

  const post = async <T extends { usage: { total_tokens: number } }>(
    model: VoyageModel,
    path: "embeddings" | "rerank",
    body: object,
    schema: z.ZodType<T>,
    plan: { estimatedTokens: number; maxTokens: number },
  ): Promise<{ value: T; call: ProviderCall }> => {
    const started = now();
    // The provider's time on requests that got no answer. It stays in latency: the provider lost it.
    let lostMs = 0;
    for (let attempt = 1; ; attempt++) {
      const entry = await pace(plan.estimatedTokens);
      // Each attempt is a paid call of its own, so one that got no answer, which Voyage may still
      // have billed, stays in the spend ledger at its maximum cost.
      let answer: { value: T; latencyMs: number };
      try {
        answer = await paidCall(ledger, job, { provider: "voyage", model, maxCostUsd: voyageCostUsd(model, plan.maxTokens) }, async () => {
          const posted = now();
          const response = await sendWithRetry(fetch, `https://api.voyageai.com/v1/${path}`, { authorization: `Bearer ${apiKey}` }, JSON.stringify(body), {
            retries: 6,
            retryOn: (status) => status === 429 || status >= 500,
            timeoutMs: REQUEST_TIMEOUT_MS,
            sleep,
            now,
          });
          // The provider's time only: what it refused with 429 is our rate limit, not the pipeline.
          const latencyMs = now() - posted - response.rateLimitedMs;
          if (response.status !== 200) throw new Error(`Voyage ${model} answered HTTP ${response.status}: ${response.text.slice(0, 300)}`);
          const parsed = schema.parse(JSON.parse(response.text));
          return { value: { value: parsed, latencyMs }, costUsd: voyageCostUsd(model, parsed.usage.total_tokens) };
        });
      } catch (error) {
        if (!(error instanceof LostRequestError)) throw error;
        lostRequests++;
        if (attempt === REQUEST_ATTEMPTS) throw error;
        lostMs += error.latencyMs;
        continue;
      }

      const tokens = answer.value.usage.total_tokens;
      entry.tokens = tokens;
      const latencyMs = lostMs + answer.latencyMs;
      return {
        value: answer.value,
        call: {
          provider: "voyage",
          model,
          inputTokens: tokens,
          outputTokens: 0,
          costUsd: voyageCostUsd(model, tokens),
          latencyMs,
          excludedMs: now() - started - latencyMs,
        },
      };
    }
  };

  // Greedy groups in the order given, each within a request's input count and planned tokens.
  const group = <T>(items: T[], tokens: (item: T) => number, maxItems: number, maxPlanned: number): T[][] => {
    const groups: T[][] = [];
    let current: T[] = [];
    let planned = 0;
    for (const item of items) {
      const size = tokens(item);
      if (size > maxPlanned) throw new Error(`A text of about ${size} tokens does not fit one Voyage request of ${maxPlanned} at the ${tier} tier`);
      if (current.length === maxItems || planned + size > maxPlanned) {
        groups.push(current);
        current = [];
        planned = 0;
      }
      current.push(item);
      planned += size;
    }
    if (current.length > 0) groups.push(current);
    return groups;
  };

  return {
    tier,
    lostRequests: () => lostRequests,
    embeddingBatches: (items, text) =>
      group(items, (item) => estimateTokens(text(item)), MAX_EMBED_INPUTS, Math.min(requestTokens, MAX_EMBED_TOKENS)),

    embed: (texts, inputType) =>
      startActiveObservation(
        `embed-${inputType}`,
        async (observation) => {
          observation.update({ model: EMBEDDING_MODEL, input: texts });
          const { value, call } = await post(
            EMBEDDING_MODEL,
            "embeddings",
            { input: texts, model: EMBEDDING_MODEL, input_type: inputType, output_dimension: EMBEDDING_DIMENSIONS },
            Embeddings,
            { estimatedTokens: texts.reduce((sum, text) => sum + estimateTokens(text), 0), maxTokens: maxTokens(texts) },
          );
          const embeddings = value.data.toSorted((a, b) => a.index - b.index).map((entry) => entry.embedding);
          if (embeddings.length !== texts.length || embeddings.some((embedding) => embedding.length !== EMBEDDING_DIMENSIONS)) {
            throw new Error(`Voyage returned ${embeddings.length} embeddings for ${texts.length} texts, or not all of ${EMBEDDING_DIMENSIONS} dimensions`);
          }
          // The vectors stay out of the trace: they are large and say nothing a reader can use.
          observation.update({ output: { dimensions: EMBEDDING_DIMENSIONS }, usageDetails: { input: call.inputTokens }, costDetails: { total: call.costUsd } });
          return { embeddings, call };
        },
        { asType: "embedding" },
      ),

    rerank: async (query, documents) => {
      // The request's tokens are the query's once per document plus every document's own.
      const queryTokens = estimateTokens(query);
      const indexed = documents.map((document, index) => ({ document, index }));
      const groups = group(indexed, ({ document }) => queryTokens + estimateTokens(document), MAX_RERANK_DOCUMENTS, Math.min(requestTokens, MAX_RERANK_TOKENS));
      const scores = new Array<number>(documents.length).fill(Number.NaN);
      const calls: ProviderCall[] = [];
      for (const part of groups) {
        const texts = part.map((entry) => entry.document);
        const { value, call } = await post(
          RERANK_MODEL,
          "rerank",
          { query, documents: texts, model: RERANK_MODEL },
          Rerank,
          {
            estimatedTokens: part.length * queryTokens + texts.reduce((sum, text) => sum + estimateTokens(text), 0),
            maxTokens: part.length * maxTokens([query]) + maxTokens(texts),
          },
        );
        for (const result of value.data) {
          const entry = part[result.index];
          if (entry) scores[entry.index] = result.relevance_score;
        }
        calls.push(call);
      }
      if (scores.some(Number.isNaN)) throw new Error(`Voyage ${RERANK_MODEL} did not score every document`);
      return { scores, calls };
    },
  };
}
