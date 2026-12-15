import { describe, expect, it } from "vitest";
import { anthropicCostUsd, deepseekCostUsd, isDeepSeekOffPeak, voyageCostUsd } from "./prices";

// Expected values are worked by hand from the list prices in docs/providers.md.
describe("anthropicCostUsd", () => {
  it("prices a Haiku call under 100,000 prompt tokens at the base rate", () => {
    const usage = { input_tokens: 1_000, output_tokens: 200 };
    expect(anthropicCostUsd("claude-haiku-5-5", usage, "standard")).toBeCloseTo(0.0002, 10);
  });

  it("prices a Haiku call over 100,000 prompt tokens at the long-prompt rate", () => {
    const usage = { input_tokens: 120_000, output_tokens: 1_000 };
    expect(anthropicCostUsd("claude-haiku-5-5", usage, "standard")).toBeCloseTo(0.0625, 10);
  });

  it("counts cache reads toward the Haiku prompt length", () => {
    const usage = { input_tokens: 1_000, cache_read_input_tokens: 100_000, output_tokens: 0 };
    // 101,000 prompt tokens: 1,000 x $0.50 + 100,000 x $0.05 per million
    expect(anthropicCostUsd("claude-haiku-5-5", usage, "standard")).toBeCloseTo(0.0055, 10);
  });

  it("halves every Sonnet rate in batch mode, cache rates included", () => {
    const usage = {
      input_tokens: 2_000,
      cache_creation_input_tokens: 4_000,
      cache_read_input_tokens: 10_000,
      output_tokens: 1_000,
    };
    // 2,000 x $1 + 4,000 x $1.25 + 10,000 x $0.05 + 1,000 x $5 per million
    expect(anthropicCostUsd("claude-sonnet-5-5", usage, "batch")).toBeCloseTo(0.0125, 10);
  });
});

describe("deepseekCostUsd", () => {
  const usage = { prompt_cache_miss_tokens: 1_000, prompt_cache_hit_tokens: 500, completion_tokens: 300 };

  it("prices a peak-hour call at the full rate", () => {
    expect(deepseekCostUsd(usage, false)).toBeCloseTo(0.000663, 12);
  });

  it("prices an off-peak call at half the rate", () => {
    expect(deepseekCostUsd(usage, true)).toBeCloseTo(0.0003315, 12);
  });
});

describe("isDeepSeekOffPeak", () => {
  it("is peak from 01:00 to 04:00 and 06:00 to 10:00 UTC on weekdays", () => {
    expect(isDeepSeekOffPeak(new Date("2026-12-14T00:59:00Z"))).toBe(true);
    expect(isDeepSeekOffPeak(new Date("2026-12-14T01:00:00Z"))).toBe(false);
    expect(isDeepSeekOffPeak(new Date("2026-12-14T03:59:00Z"))).toBe(false);
    expect(isDeepSeekOffPeak(new Date("2026-12-14T04:00:00Z"))).toBe(true);
    expect(isDeepSeekOffPeak(new Date("2026-12-14T09:59:00Z"))).toBe(false);
    expect(isDeepSeekOffPeak(new Date("2026-12-14T10:00:00Z"))).toBe(true);
  });

  it("is off-peak all weekend", () => {
    expect(isDeepSeekOffPeak(new Date("2026-12-19T02:00:00Z"))).toBe(true);
    expect(isDeepSeekOffPeak(new Date("2026-12-20T07:00:00Z"))).toBe(true);
  });
});

describe("voyageCostUsd", () => {
  it("prices embeddings and reranking per million tokens", () => {
    expect(voyageCostUsd("voyage-4", 1_000_000)).toBeCloseTo(0.06, 10);
    expect(voyageCostUsd("rerank-3", 2_000_000)).toBeCloseTo(0.1, 10);
  });
});
