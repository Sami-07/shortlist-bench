import { describe, expect, it } from "vitest";
import { anthropicCostUsd, deepseekCostUsd, voyageCostUsd } from "./prices";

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
  it("prices Hive's usage at the input and output rates", () => {
    const usage = { prompt_tokens: 1_000, completion_tokens: 300 };
    // 1,000 x $0.10 + 300 x $0.35 per million
    expect(deepseekCostUsd(usage)).toBeCloseTo(0.000205, 12);
  });

  it("prices the cached part of the prompt at the cache-read rate", () => {
    const usage = { prompt_tokens: 1_000, completion_tokens: 300, prompt_tokens_details: { cached_tokens: 400 } };
    // 600 x $0.10 + 400 x $0.003 + 300 x $0.35 per million
    expect(deepseekCostUsd(usage)).toBeCloseTo(0.0001662, 12);
  });
});

describe("voyageCostUsd", () => {
  it("prices embeddings and reranking per million tokens", () => {
    expect(voyageCostUsd("voyage-4", 1_000_000)).toBeCloseTo(0.06, 10);
    expect(voyageCostUsd("rerank-3", 2_000_000)).toBeCloseTo(0.1, 10);
  });
});
