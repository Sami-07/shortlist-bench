import { describe, expect, it } from "vitest";
import type { Criterion } from "./funnel-criteria";
import { JUDGE_HIVE_MAX_TOKENS, JUDGE_HIVE_THINKING, judgeHivePrompt, readHiveCheck } from "./judge-hive";
import { hiveRequest, type HiveCall } from "./notes-hive";
import type { VisibleRecord } from "./visible-record";

const criteria: Criterion[] = [
  { kind: "structured", field: "level", value: ["VP"], mustHave: true },
  { kind: "semantic", field: "relocation", value: ["Denver"], mustHave: true },
];
const record: VisibleRecord = {
  personId: 7,
  name: "Ines Vale",
  parts: [
    { id: "profile", evidence: { kind: "profile" }, heading: "the CRM's profile", text: "VP of Product at Garnet, 2019 to present" },
    { id: "note 1", evidence: { kind: "note", date: "2025-03-02" }, heading: "a recruiter's note written on 2025-03-02", text: "Ines would happily move to Denver for the right role." },
  ],
};

// The shape of a Hive chat completion, as saved from live calls.
const answeredCall = (content: string, finishReason: string): HiveCall => ({
  startedAt: "2026-12-17T10:00:00.000Z",
  reply: {
    status: 200,
    costUsd: 0.0003,
    latencyMs: 4200,
    body: JSON.stringify({
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finishReason }],
      usage: { prompt_tokens: 900, completion_tokens: 1100, completion_tokens_details: { reasoning_tokens: 950 } },
    }),
  },
});

describe("DeepSeek on Hive as a judge", () => {
  it("asks with the criteria check's instructions and criteria, thinking at high effort, for a json reply", () => {
    const prompt = judgeHivePrompt("VPs who would move to Denver", criteria, record);
    const { body } = hiveRequest(prompt, JUDGE_HIVE_MAX_TOKENS, undefined, JUDGE_HIVE_THINKING);
    const sent: unknown = JSON.parse(body);

    expect(sent).toMatchObject({ reasoning_effort: "high", response_format: { type: "json_object" } });
    expect(body).toContain("Judge as a careful recruiter would");
    expect(body).toContain("1. level: VP (must-have)");
    expect(body).toContain("2. would move to: Denver (must-have)");
    expect(body).toContain("happily move to Denver");
  });

  it("reads a reply the way the criteria check does: a pass needs its quote in the record", () => {
    const reply = JSON.stringify({
      checks: [
        { criterion: 1, source: "profile", quote: "VP of Product at Garnet", pass: true },
        { criterion: 2, source: "note 1", quote: "Ines is moving to Denver", pass: true },
      ],
    });
    const check = readHiveCheck(answeredCall(reply, "stop"), criteria, record);

    expect(check.outcome).toBe("checked");
    expect(check.results.map((result) => [result.pass, result.unproven])).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it("reports a reply cut off at its limit, a refused one and one that is not json, judging nothing", () => {
    expect(readHiveCheck(answeredCall("{\"checks\": [", "length"), criteria, record)).toMatchObject({ outcome: "cut_off", results: [] });
    expect(readHiveCheck(answeredCall("", "content_filter"), criteria, record)).toMatchObject({ outcome: "refused", results: [] });
    expect(readHiveCheck(answeredCall("I think so.", "stop"), criteria, record)).toMatchObject({ outcome: "failed", results: [] });
  });
});
