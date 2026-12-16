import { describe, expect, it } from "vitest";
import { formatDate, formatLatency, formatUsd } from "./format";

describe("formatting", () => {
  it("writes tiny costs in full dollars, never in exponent form", () => {
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.00000067)).toBe("$0.00000067");
    expect(formatUsd(0.0029)).toBe("$0.0029");
    expect(formatUsd(0.01)).toBe("$0.01");
  });

  it("writes latency in milliseconds under a second and seconds above, and says when it was not measured", () => {
    expect(formatLatency(887.4)).toBe("887 ms");
    expect(formatLatency(20_123)).toBe("20.1 s");
    expect(formatLatency(null)).toBe("Not measured");
  });

  it("writes a day the same way whether it comes as a date or as text", () => {
    expect(formatDate("2025-03-02")).toBe("2 Mar 2025");
    expect(formatDate(new Date("2026-12-17T23:30:00.000Z"))).toBe("17 Dec 2026");
  });
});
