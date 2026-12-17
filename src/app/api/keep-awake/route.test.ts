import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const call = (authorization?: string) =>
  GET(new NextRequest("http://localhost/api/keep-awake", { headers: authorization ? { authorization } : {} }));

describe("the keep-awake route", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("refuses a request without the cron secret, before it reaches the database", async () => {
    vi.stubEnv("CRON_SECRET", "a-long-random-test-secret");
    vi.stubEnv("SITE_DATABASE_URL", "");

    expect((await call()).status).toBe(401);
    expect((await call("Bearer another-secret")).status).toBe(401);
  });

  it("refuses every request when no cron secret is set", async () => {
    vi.stubEnv("CRON_SECRET", "");
    vi.stubEnv("SITE_DATABASE_URL", "");

    expect((await call("Bearer ")).status).toBe(401);
    expect((await call("Bearer undefined")).status).toBe(401);
  });
});
