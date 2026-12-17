import { z } from "zod";

// A Hive chat completion in the shape the real API returned on 2026-12-17 (docs/providers.md), with
// thinking counted inside the completion tokens.
export function hiveAnswer(content: string, finishReason = "stop"): Response {
  const choices = [{ index: 0, message: { role: "assistant", content }, finish_reason: finishReason }];
  const usage = { prompt_tokens: 3000, completion_tokens: 1200, prompt_tokens_details: { cached_tokens: 2500 }, completion_tokens_details: { reasoning_tokens: 1000 } };
  return new Response(JSON.stringify({ choices, usage }), { status: 200 });
}

const Request = z.object({ messages: z.tuple([z.object({ content: z.string() }), z.object({ content: z.string() })]) });

// A stand-in for Hive's chat completions as the criteria check uses them. It passes the people
// whose name passes() accepts on every criterion, quoting the first line of their profile, as a
// real pass must quote the record, and fails everyone else with no quote.
export function fakeHive(passes: (name: string) => boolean): { fetch: typeof globalThis.fetch; asked: string[] } {
  const asked: string[] = [];
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    const [system, user] = Request.parse(JSON.parse(String(init?.body))).messages;
    const criteria = system.content.match(/^\d+\. .+ \((must-have|preferred)\)$/gm)?.length ?? 0;
    const name = /^Person: (.+)$/m.exec(user.content)?.[1] ?? "";
    const profile = /\[profile\][^\n]*\n([^\n]+)/.exec(user.content)?.[1] ?? "";
    asked.push(name);
    const pass = passes(name);
    const checks = Array.from({ length: criteria }, (_, i) => ({ criterion: i + 1, source: pass ? "profile" : "", quote: pass ? profile : "", pass }));
    return hiveAnswer(JSON.stringify({ checks }));
  };
  return { fetch, asked };
}
