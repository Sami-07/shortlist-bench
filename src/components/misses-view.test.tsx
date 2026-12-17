import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SearchChoice } from "@/lib/misses-view";
import { MissesView } from "./misses-view";

const choice: SearchChoice = {
  runId: 9,
  set: "test",
  pipelines: [{ pipeline: "full_funnel_haiku", label: "Criteria search + AI check (Claude Haiku)", best: true }],
  briefs: [{ id: "T1", sentence: "Was VP Engineering at a Series B fintech", answerKeySize: 12, found: 12 }],
  pipeline: "full_funnel_haiku",
  briefId: "T1",
  stoppedAtLimit: null,
};

describe("the Misses page", () => {
  it("says a review that stopped at its limit may have left matches further down, without promising a narrower search", () => {
    const html = renderToStaticMarkup(<MissesView choice={{ ...choice, stoppedAtLimit: 1000 }} misses={[]} />);
    expect(html).toContain(
      "This search checked its first 1,000 people and stopped there while people were still passing, so more people may fit further down its ranking. " +
        "Someone running a search this broad for real would narrow it.",
    );
    expect(renderToStaticMarkup(<MissesView choice={choice} misses={[]} />)).not.toContain("stopped there");
  });
});
