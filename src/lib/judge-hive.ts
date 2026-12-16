import { z } from "zod";
import { criteriaText, INSTRUCTIONS, readCheckReply, type PersonCheck } from "./criteria-check";
import type { Criterion } from "./funnel-criteria";
import { hiveRequest, type HiveCall, type HiveThinking } from "./notes-hive";
import { renderRecord, type VisibleRecord } from "./visible-record";

// DeepSeek V4.1 Flash on Hive as a third judge in the judge check, beside Haiku and Sonnet, with
// the criteria check's own instructions and criteria. Hive documents no json schema output, so the
// prompt asks for json in words and json mode is on; the reply is then read exactly as the criteria
// check reads Claude's, so a pass still needs its quote in the record.

// Room for the answer; Hive does not say whether thinking counts inside it, so it is kept above
// the thinking cap plus a long answer.
export const JUDGE_HIVE_MAX_TOKENS = 8_000;
export const JUDGE_HIVE_THINKING: HiveThinking = { effort: "high", maxTokens: 6_000 };

const REPLY_FORMAT =
  'Reply with only a json object of this form, with one entry for each criterion: {"checks": [{"criterion": 1, "source": "note 2", "quote": "words copied from that part", "pass": true}]}';

export function judgeHivePrompt(query: string, criteria: Criterion[], record: VisibleRecord): { system: string; user: string } {
  return { system: `${INSTRUCTIONS}\n\n${REPLY_FORMAT}\n\n${criteriaText(query, criteria)}`, user: renderRecord(record) };
}

export function judgeHiveRequest(query: string, criteria: Criterion[], record: VisibleRecord): { body: string; maxCostUsd: number } {
  return hiveRequest(judgeHivePrompt(query, criteria, record), JUDGE_HIVE_MAX_TOKENS, undefined, JUDGE_HIVE_THINKING);
}

// Hive's finish reasons, in the OpenAI format it follows, in the words the criteria check reads:
// "length" is a reply cut off at its token limit and "content_filter" one the provider refused.
const STOP_REASONS: Record<string, string> = { stop: "end_turn", length: "max_tokens", content_filter: "refusal" };

const HiveReply = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }), finish_reason: z.string().nullable() })).min(1),
});

export function readHiveCheck(call: HiveCall, criteria: Criterion[], record: VisibleRecord): PersonCheck {
  const failed = (problem: string): PersonCheck => ({ personId: record.personId, outcome: "failed", problem, results: [] });
  if (!call.reply) return failed(call.error ?? "no reply was saved");
  if (call.reply.status !== 200) return failed(`HTTP ${call.reply.status}`);
  let body: unknown;
  try {
    body = JSON.parse(call.reply.body);
  } catch {
    return failed("the response is not json");
  }
  const reply = HiveReply.safeParse(body);
  if (!reply.success) return failed("the response is not a chat completion");
  const choice = reply.data.choices[0];
  const finishReason = choice?.finish_reason ?? null;
  const stopReason = finishReason === null ? null : (STOP_REASONS[finishReason] ?? finishReason);
  const text = choice?.message.content ?? "";
  return readCheckReply({ content: [{ type: "text", text }], stop_reason: stopReason, usage: { input_tokens: 0, output_tokens: 0 } }, criteria, record);
}
