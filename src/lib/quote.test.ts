import { describe, expect, it } from "vitest";
import { matchQuote } from "./quote";

const parts = [
  { id: "profile", text: "VP Sales at Umber Digital\nLocation: Austin" },
  { id: "note 1", text: "She said “closing the loop”   matters.\nNew job: SVP Sales at Ochre Works." },
];
const marked = (quote: string, cited = "note 1") => {
  const match = matchQuote(quote, parts, cited);
  const text = parts.find((part) => part.id === match?.partId)?.text;
  return match && text ? { partId: match.partId, text: text.slice(match.start, match.end) } : null;
};

describe("finding a quote in the record", () => {
  it("allows only different spacing and quotation marks, and marks the quote in the original text", () => {
    expect(marked('said "closing the loop" matters. New job')).toEqual({ partId: "note 1", text: "said “closing the loop”   matters.\nNew job" });
    expect(marked("“New job: SVP Sales at Ochre Works.”")).toEqual({ partId: "note 1", text: "New job: SVP Sales at Ochre Works." });
    expect(marked("New job: SVP of Sales at Ochre Works")).toBeNull();
    expect(marked("New job: SVP Sales ... Ochre Works")).toBeNull();
    expect(marked("new job: SVP Sales")).toBeNull();
    expect(marked("  ")).toBeNull();
  });

  it("looks in the part the model cited first, then in the others", () => {
    expect(marked("Location: Austin", "profile")?.partId).toBe("profile");
    expect(marked("Location: Austin", "note 1")?.partId).toBe("profile");
    expect(marked("SVP Sales", "profile")?.partId).toBe("note 1");
  });
});
