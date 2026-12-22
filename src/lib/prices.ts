// List prices in USD per million tokens, checked 2026-12-15. Sources are in docs/providers.md.

type AnthropicRates = { input: number; cacheWrite5m: number; cacheRead: number; output: number };

const ANTHROPIC: Record<AnthropicModel, { base: AnthropicRates; longPrompt?: AnthropicRates }> = {
  "claude-haiku-5-5": {
    base: { input: 0.1, cacheWrite5m: 0.125, cacheRead: 0.01, output: 0.5 },
    longPrompt: { input: 0.5, cacheWrite5m: 0.625, cacheRead: 0.05, output: 2.5 },
  },
  "claude-sonnet-5-5": {
    base: { input: 2, cacheWrite5m: 2.5, cacheRead: 0.1, output: 10 },
  },
};

// Haiku 5.5 charges the higher rates for the whole request once its prompt exceeds this.
const HAIKU_LONG_PROMPT_TOKENS = 100_000;

export type AnthropicModel = "claude-haiku-5-5" | "claude-sonnet-5-5";

export type AnthropicUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
};

// Cache writes are priced at the 5-minute rate: this project never requests the 1-hour cache.
export function anthropicCostUsd(model: AnthropicModel, usage: AnthropicUsage, mode: "standard" | "batch"): number {
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const promptTokens = usage.input_tokens + cacheWrite + cacheRead;
  const prices = ANTHROPIC[model];
  const rates = prices.longPrompt && promptTokens > HAIKU_LONG_PROMPT_TOKENS ? prices.longPrompt : prices.base;
  const discount = mode === "batch" ? 0.5 : 1;
  const usd =
    usage.input_tokens * rates.input +
    cacheWrite * rates.cacheWrite5m +
    cacheRead * rates.cacheRead +
    usage.output_tokens * rates.output;
  return (usd * discount) / 1_000_000;
}

// A call's tokens as Langfuse counts them: every token under exactly one key. Anthropic's
// input_tokens already leaves out the cached tokens it reports beside them.
export function anthropicUsageDetails(usage: AnthropicUsage) {
  return {
    input: usage.input_tokens,
    output: usage.output_tokens,
    cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
  };
}

// DeepSeek V4.1 Flash as served by Hive, which bills the same at every hour.
const DEEPSEEK_FLASH = { input: 0.1, cacheRead: 0.003, output: 0.35 };

export type DeepSeekUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  prompt_tokens_details?: { cached_tokens: number } | null;
};

// Assumes prompt_tokens includes the cached tokens, as in the OpenAI format; Hive does not document it.
export function deepseekCostUsd(usage: DeepSeekUsage): number {
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  const usd =
    (usage.prompt_tokens - cached) * DEEPSEEK_FLASH.input +
    cached * DEEPSEEK_FLASH.cacheRead +
    usage.completion_tokens * DEEPSEEK_FLASH.output;
  return usd / 1_000_000;
}

// Jev 1.16 on TypeSafe: an introductory $0.021 per million input tokens through 2026-12-31. Output
// tokens are free.
const JEV_INPUT = 0.021;

export function jevCostUsd(inputTokens: number): number {
  return (inputTokens * JEV_INPUT) / 1_000_000;
}

const VOYAGE = { "voyage-4": 0.06, "rerank-3": 0.05 };

export type VoyageModel = keyof typeof VOYAGE;

// List price. The first 200 million tokens per model are free, but the ledger counts list price
// so cost-per-search numbers stay honest.
export function voyageCostUsd(model: VoyageModel, totalTokens: number): number {
  return (totalTokens * VOYAGE[model]) / 1_000_000;
}
