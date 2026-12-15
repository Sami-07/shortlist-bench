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

const DEEPSEEK_FLASH_PEAK = { cacheHit: 0.006, cacheMiss: 0.3, output: 1.2 };

export type DeepSeekUsage = {
  prompt_cache_hit_tokens: number;
  prompt_cache_miss_tokens: number;
  completion_tokens: number;
};

export function deepseekCostUsd(usage: DeepSeekUsage, offPeak: boolean): number {
  const usd =
    usage.prompt_cache_hit_tokens * DEEPSEEK_FLASH_PEAK.cacheHit +
    usage.prompt_cache_miss_tokens * DEEPSEEK_FLASH_PEAK.cacheMiss +
    usage.completion_tokens * DEEPSEEK_FLASH_PEAK.output;
  return (offPeak ? usd / 2 : usd) / 1_000_000;
}

// Peak is 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday. DeepSeek also makes Chinese public
// holidays off-peak; those are not modelled, so a holiday call is over-counted, never under-counted.
export function isDeepSeekOffPeak(at: Date): boolean {
  const day = at.getUTCDay();
  if (day === 0 || day === 6) return true;
  const hour = at.getUTCHours();
  return !((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
}

const VOYAGE = { "voyage-4": 0.06, "rerank-3": 0.05 };

export type VoyageModel = keyof typeof VOYAGE;

// List price. The first 200 million tokens per model are free, but the ledger counts list price
// so cost-per-search numbers stay honest.
export function voyageCostUsd(model: VoyageModel, totalTokens: number): number {
  return (totalTokens * VOYAGE[model]) / 1_000_000;
}
