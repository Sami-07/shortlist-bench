import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { POST } from "./route";

describe("the live search route", () => {
  it("answers a body that is not JSON with its own message, before it reaches the database", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
    vi.stubEnv("VOYAGE_API_KEY", "test");
    vi.stubEnv("LIVE_DATABASE_URL", "");
    const request = new NextRequest("http://localhost/api/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"query": "fintech CT',
    });

    const response = await POST(request);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: "The search was sent in a form the site could not read. Reload the page and try again." });
    vi.unstubAllEnvs();
  });
});
