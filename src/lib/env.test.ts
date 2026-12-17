import { describe, expect, it } from "vitest";
import { readProviderEnv } from "./env";

describe("readProviderEnv", () => {
  it("returns the value when the provider's variable is set", () => {
    expect(readProviderEnv("voyage", { VOYAGE_API_KEY: "pa-test" })).toEqual({ ok: true, value: "pa-test" });
  });

  it("names the missing variable for that provider only", () => {
    const env = { ANTHROPIC_API_KEY: "sk-ant-test" };
    expect(readProviderEnv("deepseek", env)).toEqual({ ok: false, problem: "DEEPSEEK_API_KEY is not set" });
    expect(readProviderEnv("anthropic", env)).toEqual({ ok: true, value: "sk-ant-test" });
  });

  it("treats an empty value as missing", () => {
    expect(readProviderEnv("anthropic", { ANTHROPIC_API_KEY: "  " })).toEqual({
      ok: false,
      problem: "ANTHROPIC_API_KEY is not set",
    });
  });

  it("rejects a database URL that is not a Postgres connection string without echoing it", () => {
    const secret = "https://user:hunter2@example.com/db";
    const result = readProviderEnv("neon", { DATABASE_URL: secret });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("hunter2");
    expect(result).toEqual({ ok: false, problem: "DATABASE_URL is not a postgresql:// connection string" });
  });

  it("accepts a Neon connection string", () => {
    const url = "postgresql://neondb_owner:pw@ep-quiet-bird-a1b2c3d4.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
    expect(readProviderEnv("neon", { DATABASE_URL: url })).toEqual({ ok: true, value: url });
  });
});
