import { describe, expect, it } from "vitest";
import type { NotesInput } from "./notes";
import { correction } from "./notes-correction";

const input: NotesInput = { personId: 1, name: "Ada Lim", pronoun: "she", notes: [] };

describe("correction", () => {
  it("treats an added fact whose kind is a built-in object name as any other unplanned fact", () => {
    expect(correction(input, ["note 1: added constructor: the board"])).toContain(
      `Note 1 wrote "the board", which is not among its facts or is ruled out above: leave it out or put it another way.`,
    );
  });
});
