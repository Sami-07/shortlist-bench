import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StoredExample } from "@/lib/examples";
import { ExampleSearches } from "./example-searches";

const exampleOf = (briefId: string, sentence: string): StoredExample => ({
  briefId,
  family: 2,
  sentence,
  pipeline: "full_funnel_haiku",
  detail: { criteria: [{ kind: "semantic", field: "relocation", value: ["Singapore"], mustHave: true }], lanes: { structured: [], notes: [] }, checked: [] },
  people: [],
  latencyMs: 4_230,
  usage: [{ provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 900, outputTokens: 120, costUsd: 0.0015, latencyMs: 900, excludedMs: 0 }],
  madeAt: "2026-12-17T08:00:00.000Z",
  commit: "abc1234",
});

const examples = [exampleOf("D3", "sales leaders open to moving to Singapore"), exampleOf("D1", "was a CMO at a devtools company")];
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("the example searches", () => {
  it("say plainly when none is stored, and nothing more", () => {
    expect(text(renderToStaticMarkup(<ExampleSearches examples={[]} chosen={null} />))).toBe("No example searches have been stored yet.");
  });

  it("link to every example and show the first when none is chosen", () => {
    const html = renderToStaticMarkup(<ExampleSearches examples={examples} chosen={null} />);

    expect(html).toMatch(/<a aria-current="page"[^>]*href="\/search\?example=D3"/);
    expect(html).toMatch(/<a class="[^"]*" href="\/search\?example=D1"/);
    expect(text(html)).toContain("“sales leaders open to moving to Singapore” Evidence only in notes.");
  });

  it("show the chosen example with its time, cost and the run it came from", () => {
    const shown = text(renderToStaticMarkup(<ExampleSearches examples={examples} chosen="D1" />));

    expect(shown).toContain("“was a CMO at a devtools company”");
    expect(shown).toContain("Time 4.2 s Cost $0.0015 Models called claude-haiku-5-5");
    expect(shown).toContain("This search was run on 17 Dec 2026 with the Full funnel (Haiku) pipeline. Commit abc1234");
    expect(shown).not.toContain("Run for real");
  });

  it("say so when the chosen example does not exist", () => {
    const shown = text(renderToStaticMarkup(<ExampleSearches examples={examples} chosen="T1" />));

    expect(shown).toContain("There is no example search with that name.");
    expect(shown).not.toContain("Time");
  });
});
