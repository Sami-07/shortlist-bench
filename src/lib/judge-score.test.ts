import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import {
  compareJudges,
  effectiveSize,
  JUDGE_CHECK_CAVEATS,
  JUDGE_CHECK_MEANING,
  rate,
  replaceJudgeChecks,
  scoreJudge,
  type JudgedPair,
  StoredJudge,
} from "./judge-score";
import { openTestDatabases } from "../test-helpers/test-database";

const pair = (
  personId: number,
  truth: boolean,
  verdict: boolean | null,
  field: JudgedPair["field"] = "level",
  evidence: JudgedPair["evidence"] = "profile",
  criterion = 0,
): JudgedPair => ({ searchId: "J01", personId, criterion, field, evidence, truth, verdict, unproven: false });

// One call's three pairs, all true, with whether a judge got each right.
const call = (personId: number, rights: [boolean, boolean, boolean]) => rights.map((right, i) => pair(personId, true, right, "level", "profile", i));

describe("a rate with its 95% interval", () => {
  it("is Wilson's score interval, which stays inside 0 to 1", () => {
    const { value, low, high } = rate(45, 50, 50);

    expect(value).toBe(0.9);
    expect(low).toBeCloseTo(0.7864, 4);
    expect(high).toBeCloseTo(0.9565, 4);
    expect(rate(10, 10, 10).high).toBeCloseTo(1, 10);
  });

  it("is wider when the pairs are worth fewer independent ones", () => {
    const independent = rate(45, 50, 50);
    const together = rate(45, 50, 25);

    expect(together.value).toBe(0.9);
    expect(together.low).toBeLessThan(independent.low ?? 0);
    expect(together.high).toBeGreaterThan(independent.high ?? 1);
  });

  it("has no value when nothing was counted", () => {
    expect(rate(0, 0, 0)).toEqual({ count: 0, of: 0, value: null, low: null, high: null });
  });
});

describe("how many independent pairs a set of pairs is worth", () => {
  it("is the number of calls when each call gives the same number of pairs, and every pair when each gives one", () => {
    expect(effectiveSize([...call(1, [true, true, true]), ...call(2, [true, true, true]), ...call(3, [true, true, true])])).toBe(3);
    expect(effectiveSize([pair(1, true, true), pair(2, true, true), pair(3, true, true)])).toBe(3);
  });

  it("weighs a call with more pairs more when calls give different numbers", () => {
    // Calls of 1 and 2 pairs: (1 + 2)^2 / (1 + 4).
    expect(effectiveSize([pair(1, true, true), pair(2, true, true, "level", "profile", 0), pair(2, true, true, "level", "profile", 1)])).toBeCloseTo(1.8, 10);
  });
});

describe("a judge's score", () => {
  it("counts a pair with no verdict as wrong, but as neither a false pass nor a false fail", () => {
    const score = scoreJudge([pair(1, true, true), pair(2, false, true), pair(3, true, false), pair(4, false, null), pair(5, false, false)]);

    expect(score.pairs).toBe(5);
    expect(score.noVerdict).toBe(1);
    expect(score.accuracy).toMatchObject({ count: 2, of: 5 });
    expect(score.falsePass).toMatchObject({ count: 1, of: 3 });
    expect(score.falseFail).toMatchObject({ count: 1, of: 2 });
  });

  it("scores an unproven pass as the pass it is, and counts it", () => {
    const unproven = (personId: number, truth: boolean): JudgedPair => ({ ...pair(personId, truth, true), unproven: true });
    const score = scoreJudge([unproven(1, false), unproven(2, true), pair(3, false, false)]);

    expect(score.unprovenPasses).toBe(2);
    expect(score.accuracy).toMatchObject({ count: 2, of: 3 });
    expect(score.falsePass).toMatchObject({ count: 1, of: 2 });
  });

  it("gives the whole score an interval at the number of calls, as their pairs are not independent", () => {
    const pairs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].flatMap((personId) => call(personId, [true, true, personId > 2]));
    const score = scoreJudge(pairs);

    expect(score.accuracy).toEqual(rate(28, 30, 10));
  });

  it("splits the same counts by field and by where the evidence sits", () => {
    const score = scoreJudge([pair(1, true, true, "level", "profile"), pair(2, true, false, "relocation", "notes"), pair(3, false, false, "relocation", "notes")]);

    expect(score.byField.level?.accuracy).toMatchObject({ count: 1, of: 1 });
    expect(score.byField.relocation?.accuracy).toMatchObject({ count: 1, of: 2 });
    expect(score.byField.relocation?.falseFail).toMatchObject({ count: 1, of: 1 });
    expect(score.byEvidence.notes?.pairs).toBe(2);
    expect(score.byEvidence.profile?.pairs).toBe(1);
  });

  it("counts the near-misses let through, passed on every criterion, out of the people who miss exactly one", () => {
    const person = (personId: number, truths: boolean[], verdicts: (boolean | null)[]) =>
      truths.map((truth, i) => pair(personId, truth, verdicts[i] ?? null, "level", "profile", i));
    const letThrough = person(1, [true, true, false], [true, true, true]);
    const caught = person(2, [true, true, false], [true, true, false]);
    const noVerdict = person(3, [true, true, false], [null, null, null]);
    const meetsOnlyOne = person(4, [true, false, false], [true, true, true]);

    expect(scoreJudge([...letThrough, ...caught, ...noVerdict, ...meetsOnlyOne]).nearMissesLetThrough).toEqual(rate(1, 3, 3));
  });
});

describe("comparing two judges on the same pairs", () => {
  it("gives the difference in accuracy, and tests it on calls, not pairs", () => {
    // Every pair of three calls only the first got right: nine pairs, but only three calls.
    const first = [...call(1, [true, true, true]), ...call(2, [true, true, true]), ...call(3, [true, true, true])];
    const second = [...call(1, [false, false, false]), ...call(2, [false, false, false]), ...call(3, [false, false, false])];
    const comparison = compareJudges(first, second);

    expect(comparison).toMatchObject({ calls: 3, pairs: 9, difference: 1, firstBetter: 3, secondBetter: 0 });
    expect(comparison.pValue).toBeCloseTo(2 / 8, 10);
  });

  it("lets a call go to the judge that got more of its pairs right, and leaves out calls they tie on", () => {
    // 9 calls the first takes, 1 the second takes and 1 tie: p = 2 x (1 + 10) / 2^10.
    const firsts = [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((personId) => call(personId, [true, true, false]));
    const seconds = [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((personId) => call(personId, [true, false, false]));
    const first = [...firsts, ...call(10, [false, false, false]), ...call(11, [true, false, false])];
    const second = [...seconds, ...call(10, [true, true, false]), ...call(11, [false, true, false])];
    const comparison = compareJudges(first, second);

    expect(comparison).toMatchObject({ calls: 11, firstBetter: 9, secondBetter: 1 });
    expect(comparison.difference).toBeCloseTo((9 - 2) / 33, 10);
    expect(comparison.pValue).toBeCloseTo(22 / 1024, 10);
  });

  it("counts a pair with no verdict as wrong", () => {
    const comparison = compareJudges([pair(1, true, null)], [pair(1, true, true)]);

    expect(comparison).toMatchObject({ difference: -1, firstBetter: 0, secondBetter: 1 });
  });

  it("refuses judges that judged different pairs", () => {
    expect(() => compareJudges([pair(1, true, true)], [pair(2, true, true)])).toThrow("same pairs");
  });
});

describe("stored judge results", () => {
  const storedFor = (judge: StoredJudge["judge"]): StoredJudge => ({
    judge,
    model: judge === "deepseek" ? "deepseek-ai/deepseek-v4.1-flash-1214" : `claude-${judge}-5-5`,
    settings: { effort: judge === "deepseek" ? "high" : "medium" },
    thinking: judge === "deepseek" ? "thinking at high effort" : "adaptive thinking at medium effort",
    calls: 2,
    outcomes: { checked: 1, refused: 0, cut_off: 1, failed: 0 },
    costUsd: 0.004,
    latencyMs: judge === "deepseek" ? { median: 4200, p90: 9100 } : null,
    score: scoreJudge([pair(1, true, true), pair(2, false, null)]),
    comparisons: { [judge === "haiku" ? "sonnet" : "haiku"]: compareJudges([pair(1, true, true)], [pair(1, true, false)]) },
    meaning: JUDGE_CHECK_MEANING,
    caveats: JUDGE_CHECK_CAVEATS,
  });

  const readStored = async (site: Awaited<ReturnType<typeof openTestDatabases>>["site"]) =>
    (await site.selectFrom("bench.judge_check").select("result").orderBy("judge").execute()).map((row) => StoredJudge.parse(row.result));

  it("are read back by the site's login as they were saved", async () => {
    const { owner, site, close } = await openTestDatabases();
    await replaceJudgeChecks(owner, [storedFor("haiku"), storedFor("deepseek")]);

    expect(await readStored(site)).toEqual([storedFor("deepseek"), storedFor("haiku")]);
    await close();
  });

  it("are replaced as a whole set, and the pipeline's login cannot read them", async () => {
    const { owner, site, pipeline, close } = await openTestDatabases();
    await replaceJudgeChecks(owner, [storedFor("haiku"), storedFor("sonnet")]);

    await replaceJudgeChecks(owner, [storedFor("deepseek")]);

    expect((await readStored(site)).map((stored) => stored.judge)).toEqual(["deepseek"]);
    await expect(sql`select * from bench.judge_check`.execute(pipeline)).rejects.toThrow();
    await close();
  });
});
