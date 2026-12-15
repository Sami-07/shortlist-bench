import { describe, expect, it } from "vitest";
import type { FactDetail, NoteInput } from "./notes";
import { scanNote } from "./notes-scan";

const companies = ["Kestrelmead Labs", "Ashgrove Systems", "Garnet Works"];
const note = (facts: FactDetail[]): NoteInput => ({
  seq: 1,
  writtenOn: "2026-05-04",
  kind: "call",
  recruiter: { name: "Dana Whitlock", style: "terse" },
  facts,
});
const scan = (text: string, facts: FactDetail[]) => scanNote(text, note(facts), companies);
const kinds = (findings: ReturnType<typeof scanNote>) => findings.map((finding) => `${finding.problem} ${finding.kind}`);

const settled: FactDetail = { kind: "availability", availability: "settled" };
const open: FactDetail = { kind: "availability", availability: "open" };
const active: FactDetail = { kind: "availability", availability: "actively looking" };
const pay: FactDetail = { kind: "pay", fromK: 250, topK: 300 };
const seat: FactDetail = {
  kind: "seat",
  company: "Kestrelmead Labs",
  function: "Engineering",
  level: "VP",
  startYear: 2021,
  endYear: null,
  held: "now",
  newMove: false,
};
const finalist: FactDetail = {
  kind: "candidacy",
  company: "Ashgrove Systems",
  function: "Sales",
  level: "C-level",
  year: 2022,
  stage: "finalist",
  reason: "client chose someone else",
};
const filler = "Lovely chat, warm and funny, two dogs and a garden full of tomatoes. We laughed a lot about her cooking.";

describe("the rule-based leak scan", () => {
  it("passes a note that carries exactly its facts", () => {
    expect(scan(`Mina is settled, not looking, happy where she is. Expects about $275k. ${filler}`, [settled, pay])).toEqual([]);
    expect(scan(`Mina is VP Engineering at Kestrelmead Labs since 2021. ${filler}`, [seat])).toEqual([]);
    expect(
      scan(`Mina made the final round of our CRO search for Ashgrove Systems, client went with someone else. ${filler}`, [finalist]),
    ).toEqual([]);
  });

  it("finds places, relocation, pay, availability, past searches and years that the note's plan does not carry", () => {
    expect(kinds(scan(`Mina, based in Boston, would happily relocate. ${filler}`, [settled]))).toEqual(
      expect.arrayContaining(["added place", "added relocation", "missing availability"]),
    );
    expect(kinds(scan(`Mina is settled, not looking. Her comp is around $320k. ${filler}`, [settled]))).toEqual(["added pay"]);
    expect(kinds(scan(`Settled, not looking. We interviewed her for a role in 2019. ${filler}`, [settled]))).toEqual(
      expect.arrayContaining(["added past search", "added year"]),
    );
    expect(kinds(scan(`Settled, not looking. Now at Garnet Works. ${filler}`, [settled]))).toEqual(["added company"]);
    expect(scan(`Settled, not looking, said to us to touch base later. ${filler}`, [settled])).toEqual([]);
  });

  it("finds a planned fact that is missing or blurred", () => {
    expect(kinds(scan(`Mina expects $310k. ${filler}`, [pay]))).toEqual(["missing pay"]);
    expect(scan(`Open to a chat if the right thing comes up, not job hunting. ${filler}`, [open])).toEqual([]);
    expect(scan(`Open to the right role rather than job hunting. ${filler}`, [open])).toEqual([]);
    expect(scan(`Open to a chat, though not out there job hunting or actively searching. ${filler}`, [open])).toEqual([]);
    expect(
      scan(`Kestrelmead Labs is publicly traded. ${filler}`, [{ kind: "company", company: "Kestrelmead Labs", attribute: "ownership", value: "public", worksThere: true }]),
    ).toEqual([]);
    expect(kinds(scan(`Open to the right thing but actively interviewing too. ${filler}`, [open]))).toEqual(["added availability"]);
    expect(kinds(scan(`Open to a chat, never pushy, but actively interviewing. ${filler}`, [open]))).toEqual(["added availability"]);
    expect(kinds(scan(`Happy where she is. ${filler}`, [active]))).toEqual(expect.arrayContaining(["missing availability"]));
    expect(kinds(scan(`Mina is VP Engineering at Kestrelmead since 2021. ${filler}`, [seat]))).toEqual(["missing seat"]);
    expect(kinds(scan(`Mina was shortlisted in our CRO search for Ashgrove Systems. ${filler}`, [finalist]))).toEqual(["missing past search"]);
  });
});
