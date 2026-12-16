import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "./db";
import { BudgetExceededError, paidCall, spentUsd, type Job } from "./spend";
import { openCuttableTestDatabase, openTestDatabase } from "./test-database";

function job(name: string, budgetUsd: number, lines: string[] = []): Job {
  return { name, budgetUsd, log: (line) => lines.push(line) };
}

const costs = (costUsd: number) => async () => ({ value: "done", costUsd });

describe("paidCall", () => {
  let db: Kysely<Database>;
  beforeEach(async () => {
    db = await openTestDatabase();
  });
  afterEach(async () => {
    await db.destroy();
  });

  it("returns the call's value, records its actual cost and prints the running total", async () => {
    const lines: string[] = [];
    const notes = job("notes", 5, lines);
    const call = { provider: "deepseek", model: "deepseek-flash", maxCostUsd: 0.5 } as const;

    expect(await paidCall(db, notes, call, costs(0.25))).toBe("done");
    await paidCall(db, notes, call, costs(0.1));

    expect(await spentUsd(db, "deepseek")).toBeCloseTo(0.35, 10);
    expect(lines).toEqual([
      "[notes] spent $0.250000 of $5.00 job budget; deepseek total $0.250000 of $30.00",
      "[notes] spent $0.350000 of $5.00 job budget; deepseek total $0.350000 of $30.00",
    ]);
  });

  it("stops before a call that could take the job past its budget, without making it", async () => {
    const notes = job("notes", 1);
    const call = { provider: "deepseek", model: "deepseek-flash", maxCostUsd: 0.9 } as const;
    await paidCall(db, notes, call, costs(0.9));

    let called = false;
    const next = paidCall(db, notes, { ...call, maxCostUsd: 0.2 }, async () => {
      called = true;
      return { value: "done", costUsd: 0.2 };
    });

    await expect(next).rejects.toThrow(BudgetExceededError);
    await expect(next).rejects.toThrow("job notes has $0.100000 left of its $1.00 budget");
    expect(called).toBe(false);
    expect(await spentUsd(db, "deepseek")).toBeCloseTo(0.9, 10);
  });

  it("holds Anthropic to $15 in total across jobs, whatever each job's own budget", async () => {
    const sonnet = { provider: "anthropic", model: "claude-sonnet-5-5" } as const;
    await paidCall(db, job("sonnet-run", 20), { ...sonnet, maxCostUsd: 14.99 }, costs(14.99));

    const next = paidCall(db, job("live-search", 1), { ...sonnet, maxCostUsd: 0.02 }, costs(0.02));

    await expect(next).rejects.toThrow("anthropic has $0.010000 left of its $15.00 cap");
  });

  it("holds DeepSeek to $30 in total", async () => {
    const flash = { provider: "deepseek", model: "deepseek-flash" } as const;
    await paidCall(db, job("notes", 40), { ...flash, maxCostUsd: 29.5 }, costs(29.5));

    await expect(paidCall(db, job("leak-check", 1), { ...flash, maxCostUsd: 0.6 }, costs(0.6))).rejects.toThrow(
      BudgetExceededError,
    );
  });

  it("counts calls still in flight, so concurrent calls cannot overshoot together", async () => {
    const notes = job("notes", 1);
    const call = { provider: "deepseek", model: "deepseek-flash", maxCostUsd: 0.15 } as const;

    const results = await Promise.allSettled(Array.from({ length: 10 }, () => paidCall(db, notes, call, costs(0.15))));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(6);
    expect(await spentUsd(db, "deepseek")).toBeLessThanOrEqual(1);
  });

  it("records the true cost and stops the job when a call costs more than it reserved", async () => {
    const call = { provider: "deepseek", model: "deepseek-flash", maxCostUsd: 0.1 } as const;

    const over = paidCall(db, job("notes", 5), call, costs(0.3));

    await expect(over).rejects.toThrow("deepseek-flash cost $0.300000 but only $0.100000 was reserved");
    expect(await spentUsd(db, "deepseek")).toBeCloseTo(0.3, 10);
  });

  it("holds a job with a budget for the day to it, counting only what it spent since midnight UTC", async () => {
    const live = { ...job("live-search", 5), dayBudgetUsd: 0.5 };
    const call = { provider: "anthropic", model: "claude-haiku-5-5", maxCostUsd: 0.3 } as const;
    await paidCall(db, live, call, costs(0.3));
    await db.updateTable("spend").set({ created_at: new Date(Date.now() - 24 * 60 * 60 * 1000) }).execute();
    await paidCall(db, live, call, costs(0.3));

    const next = paidCall(db, live, call, costs(0.3));

    await expect(next).rejects.toThrow(BudgetExceededError);
    await expect(next).rejects.toThrow("job live-search has $0.200000 left of its $0.50 budget for today (UTC)");
  });

  it("makes no new call once the job is told to stop, and reserves nothing for it", async () => {
    const stop = new AbortController();
    const live = { ...job("live-search", 5), signal: stop.signal };
    const call = { provider: "anthropic", model: "claude-haiku-5-5", maxCostUsd: 0.3 } as const;
    await paidCall(db, live, call, costs(0.1));
    stop.abort();

    await expect(paidCall(db, live, call, costs(0.1))).rejects.toMatchObject({ name: "AbortError" });
    expect(await spentUsd(db, "anthropic")).toBeCloseTo(0.1, 10);
  });

  it("tells the job what each call adds to its count: its maximum while in flight, then its cost", async () => {
    const counted: number[] = [];
    const live = { ...job("live-search", 5), count: (usd: number) => counted.push(usd) };
    const call = { provider: "anthropic", model: "claude-haiku-5-5", maxCostUsd: 0.3 } as const;
    await paidCall(db, live, call, costs(0.1));
    const failing = paidCall(db, live, call, async () => {
      throw new Error("socket hang up");
    });
    await expect(failing).rejects.toThrow("socket hang up");

    expect(counted.reduce((sum, usd) => sum + usd, 0)).toBeCloseTo(0.4, 10);
    expect(await spentUsd(db, "anthropic")).toBeCloseTo(0.4, 10);
  });

  it("keeps a failed call counted at its maximum, since the provider may have billed it", async () => {
    const call = { provider: "anthropic", model: "claude-haiku-5-5", maxCostUsd: 0.03 } as const;
    const failing = paidCall(db, job("parse", 1), call, async () => {
      throw new Error("socket hang up");
    });

    await expect(failing).rejects.toThrow("socket hang up");
    expect(await spentUsd(db, "anthropic")).toBeCloseTo(0.03, 10);
  });
});

describe("spend ledger", () => {
  let dataDir: string;
  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "spend-"));
  });
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("keeps totals after the process restarts", async () => {
    const first = await openTestDatabase(dataDir);
    await paidCall(first, job("notes", 5), { provider: "deepseek", model: "deepseek-flash", maxCostUsd: 1 }, costs(0.4));
    await first.destroy();

    const second = await openTestDatabase(dataDir);
    const lines: string[] = [];
    await paidCall(second, job("notes", 5, lines), { provider: "deepseek", model: "deepseek-flash", maxCostUsd: 1 }, costs(0.1));

    expect(lines).toEqual(["[notes] spent $0.500000 of $5.00 job budget; deepseek total $0.500000 of $30.00"]);
    await second.destroy();
  });
});

describe("paidCall over a connection that drops", () => {
  const call = { provider: "deepseek", model: "deepseek-flash", maxCostUsd: 0.5 } as const;
  const quiet = (lines: string[] = []): Job => ({ name: "notes", budgetUsd: 5, log: (line) => lines.push(line), quiet: true, sleep: async () => {} });

  it("tries a reservation again when the connection drops before it reaches the database", async () => {
    const { db, cut } = await openCuttableTestDatabase();
    cut("before", 2);
    expect(await paidCall(db, quiet(), call, costs(0.2))).toBe("done");
    expect(await spentUsd(db, "deepseek")).toBeCloseTo(0.2, 10);
    await db.destroy();
  });

  it("counts a reservation whose reply was lost at its maximum, so the ledger can only count too much", async () => {
    const { db, cut } = await openCuttableTestDatabase();
    cut("after");
    expect(await paidCall(db, quiet(), call, costs(0.2))).toBe("done");
    expect(await spentUsd(db, "deepseek")).toBeCloseTo(0.5 + 0.2, 10);
    await db.destroy();
  });

  it("settles a call again when the reply to its settlement was lost, and counts it once", async () => {
    const { db, cut } = await openCuttableTestDatabase();
    const settledAfterCut = async () => {
      cut("after");
      return { value: "done", costUsd: 0.2 };
    };
    expect(await paidCall(db, quiet(), call, settledAfterCut)).toBe("done");
    expect(await spentUsd(db, "deepseek")).toBeCloseTo(0.2, 10);
    await db.destroy();
  });

  it("gives up on a connection that stays down, keeping the call counted at its maximum", async () => {
    const { db, cut } = await openCuttableTestDatabase();
    const settleNever = async () => {
      cut("before", 100);
      return { value: "done", costUsd: 0.2 };
    };
    await expect(paidCall(db, quiet(), call, settleNever)).rejects.toThrow("stays counted at its maximum");
    await db.destroy();
  });

  it("prints no spend line, and reads no totals, for a quiet job", async () => {
    const lines: string[] = [];
    const db = await openTestDatabase();
    await paidCall(db, quiet(lines), call, costs(0.2));
    expect(lines).toEqual([]);
    await db.destroy();
  });
});
