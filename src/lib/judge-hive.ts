import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { criteriaText, INSTRUCTIONS, readCheckReply, type PersonCheck } from "./criteria-check";
import type { Criterion } from "./funnel-criteria";
import { answered, HiveCall, hiveUsage, JobStopped, type Hive, type HiveThinking } from "./notes-hive";
import { renderRecord, type VisibleRecord } from "./visible-record";

// DeepSeek V4.1 Flash on Hive as a third judge in the judge check, beside Haiku and Sonnet, with
// the criteria check's own instructions and criteria. Hive documents no json schema output, so the
// prompt asks for json in words and json mode is on; the reply is then read exactly as the criteria
// check reads Claude's, so a pass still needs its quote in the record.

// Hive reports thinking inside completion_tokens, so the output cap leaves a long answer room
// above the thinking cap. The thinking cap is twice the most a trial call thought (5,632 tokens),
// so it seldom cuts high effort short.
export const JUDGE_HIVE_MAX_TOKENS = 16_000;
export const JUDGE_HIVE_THINKING: HiveThinking = { effort: "high", maxTokens: 12_000 };

const REPLY_FORMAT =
  'Reply with only a json object of this form, with one entry for each criterion: {"checks": [{"criterion": 1, "source": "note 2", "quote": "words copied from that part", "pass": true}]}';

export function judgeHivePrompt(query: string, criteria: Criterion[], record: VisibleRecord): { system: string; user: string } {
  return { system: `${INSTRUCTIONS}\n\n${REPLY_FORMAT}\n\n${criteriaText(query, criteria)}`, user: renderRecord(record) };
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
  return readCheckReply({ content: [{ type: "text", text }], stop_reason: stopReason }, criteria, record);
}

// One person to judge against one search's criteria; id names the file their calls are kept in.
export type HiveJudgeItem = { id: string; query: string; criteria: Criterion[]; record: VisibleRecord };
export type HiveJudged = { checks: Map<string, PersonCheck>; latenciesMs: number[]; tokens: { input: number; cached: number; output: number; reasoning: number } };

// Judges every item on Hive, concurrency at a time. Each item's calls are kept in its own file in
// folder, and an answered call found there is read, never paid for again. Any error stops the job:
// no new call starts, the calls in flight finish and are settled in the ledger, and only then is
// the error thrown, so the caller cannot close the ledger under a paid call.
export async function judgeWithHive(hive: Hive, folder: string, items: HiveJudgeItem[], concurrency: number): Promise<HiveJudged> {
  const checks = new Map<string, PersonCheck>();
  const latenciesMs: number[] = [];
  const tokens = { input: 0, cached: 0, output: 0, reasoning: 0 };
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined && !hive.stopped; item = queue.shift()) {
      try {
        const path = join(folder, `${item.id}.json`);
        const saved = await readFile(path, "utf8").catch((error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") return "[]";
          throw error;
        });
        const calls = z.array(HiveCall).parse(JSON.parse(saved));
        let call = calls.findLast(answered);
        if (!call) {
          const save = () => writeFile(path, JSON.stringify(calls, null, 2));
          const prompt = judgeHivePrompt(item.query, item.criteria, item.record);
          call = await hive.call(calls, (startedAt) => ({ startedAt }), save, prompt, JUDGE_HIVE_MAX_TOKENS, undefined, JUDGE_HIVE_THINKING);
        }
        checks.set(item.id, readHiveCheck(call, item.criteria, item.record));
        if (call.reply?.latencyMs !== undefined) latenciesMs.push(call.reply.latencyMs);
        // An error answer's body, such as a 400's, need not be json; it then reports no usage.
        const usage = call.reply ? hiveUsage(call.reply.body) : null;
        if (usage) {
          tokens.input += usage.prompt_tokens;
          tokens.cached += usage.prompt_tokens_details?.cached_tokens ?? 0;
          tokens.output += usage.completion_tokens;
          tokens.reasoning += usage.completion_tokens_details?.reasoning_tokens ?? 0;
        }
      } catch (error) {
        if (!(error instanceof JobStopped)) hive.stop(error instanceof Error ? error : new Error(String(error)));
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (hive.stopped) throw hive.stopped;
  return { checks, latenciesMs, tokens };
}
