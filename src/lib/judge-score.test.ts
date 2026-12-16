import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { compareJudges, rate, readJudgeChecks, replaceJudgeChecks, scoreJudge, type JudgedPair, type StoredJudge } from "./judge-score";
import { openTestDatabases } from "./test-database";

const pair = (personId: number, truth: boolean, verdict: boolean | null, field: JudgedPair["field"] = "level", evidence: JudgedPair["evidence"] = "profile"): JudgedPair => ({
  searchId: "J01",
  personId,
  criterion: 0,
  field,
  evidence,
  truth,
  verdict,
});

describe("a rate with its 95% interval", () => {
  it("is Wilson's score interval, which stays inside 0 to 1", () => {
    const { value, low, high } = rate(45, 50);

    expect(value).toBe(0.9);
    expect(low).toBeCloseTo(0.7864, 4);
    expect(high).toBeCloseTo(0.9565, 4);
    expect(rate(10, 10).high).toBeCloseTo(1, 10);
  });

  it("has no value when nothing was counted", () => {
    expect(rate(0, 0)).toEqual({ count: 0, of: 0, value: null, low: null, high: null });
  });
});

describe("a judge's score", () => {
  it("counts accuracy over the pairs it judged, false passes over false pairs and false fails over true ones", () => {
    const score = scoreJudge([pair(1, true, true), pair(2, false, true), pair(3, true, false), pair(4, false, null), pair(5, false, false)]);

    expect(score.pairs).toBe(5);
    expect(score.judged).toBe(4);
    expect(score.accuracy).toMatchObject({ count: 2, of: 4 });
    expect(score.falsePass).toMatchObject({ count: 1, of: 2 });
    expect(score.falseFail).toMatchObject({ count: 1, of: 2 });
  });

  it("splits the same counts by field and by where the evidence sits", () => {
    const score = scoreJudge([pair(1, true, true, "level", "profile"), pair(2, true, false, "relocation", "notes"), pair(3, false, false, "relocation", "notes")]);

    expect(score.byField.level?.accuracy).toMatchObject({ count: 1, of: 1 });
    expect(score.byField.relocation?.accuracy).toMatchObject({ count: 1, of: 2 });
    expect(score.byField.relocation?.falseFail).toMatchObject({ count: 1, of: 1 });
    expect(score.byEvidence.notes?.judged).toBe(2);
    expect(score.byEvidence.profile?.judged).toBe(1);
  });
});

describe("comparing two judges on the same pairs", () => {
  const judged = (rights: boolean[]) => rights.map((right, i) => pair(i, true, right));

  it("calls a difference real when an exact test on the pairs only one got right puts it under 5%", () => {
    // 8 pairs only the first got right, 1 only the second: p = 2 x (1 + 9) / 2^9.
    const first = judged([...Array<boolean>(8).fill(true), false, true, false]);
    const second = judged([...Array<boolean>(8).fill(false), true, true, false]);
    const comparison = compareJudges(first, second);

    expect(comparison).toMatchObject({ pairs: 11, onlyFirstRight: 8, onlySecondRight: 1, real: true });
    expect(comparison.pValue).toBeCloseTo(20 / 512, 10);
  });

  it("does not call a small difference real, and leaves out pairs either judge gave no verdict on", () => {
    const first = judged([true, true, true, true, true, false, false]);
    const second = judged([false, false, false, false, false, true, true]);
    second.push(pair(99, true, null));
    first.push(pair(99, true, true));
    const comparison = compareJudges(first, second);

    expect(comparison).toMatchObject({ pairs: 7, onlyFirstRight: 5, onlySecondRight: 2, real: false });
    expect(comparison.pValue).toBeCloseTo(58 / 128, 10);
  });
});

describe("stored judge results", () => {
  const storedFor = (judge: StoredJudge["judge"]): StoredJudge => ({
    judge,
    model: judge === "deepseek" ? "deepseek-ai/deepseek-v4.1-flash-1214" : `claude-${judge}-5-5`,
    settings: { effort: judge === "deepseek" ? "high" : "medium" },
    calls: 2,
    outcomes: { checked: 1, refused: 0, cut_off: 1, failed: 0 },
    costUsd: 0.004,
    latencyMs: judge === "deepseek" ? { median: 4200, p90: 9100 } : null,
    score: scoreJudge([pair(1, true, true), pair(2, false, null)]),
    comparisons: { [judge === "haiku" ? "sonnet" : "haiku"]: compareJudges([pair(1, true, true)], [pair(1, true, false)]) },
  });

  it("are read back by the site's login as they were saved", async () => {
    const { owner, site, close } = await openTestDatabases();
    await replaceJudgeChecks(owner, [storedFor("haiku"), storedFor("deepseek")]);

    expect(await readJudgeChecks(site)).toEqual([storedFor("deepseek"), storedFor("haiku")]);
    await close();
  });

  it("are replaced as a whole set, and the pipeline's login cannot read them", async () => {
    const { owner, site, pipeline, close } = await openTestDatabases();
    await replaceJudgeChecks(owner, [storedFor("haiku"), storedFor("sonnet")]);

    await replaceJudgeChecks(owner, [storedFor("deepseek")]);

    expect((await readJudgeChecks(site)).map((stored) => stored.judge)).toEqual(["deepseek"]);
    await expect(sql`select * from bench.judge_check`.execute(pipeline)).rejects.toThrow();
    await close();
  });
});
