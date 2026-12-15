import { describe, expect, it } from "vitest";
import type { FactDetail, NoteInput } from "./notes";
import { payFigures, scanNote } from "./notes-scan";

const companies = ["Kestrelmead Labs", "Ashgrove Systems", "Garnet Works"];
const note = (facts: FactDetail[]): NoteInput => ({
  seq: 1,
  writtenOn: "2026-05-04",
  kind: "call",
  recruiter: { name: "Dana Whitlock", style: "terse" },
  facts,
  smallTalk: null,
  manner: "calm",
});
const scan = (text: string, facts: FactDetail[]) => scanNote(text, note(facts), companies);
const kinds = (findings: ReturnType<typeof scanNote>) => findings.map((finding) => `${finding.problem} ${finding.kind}`);

const plain = { say: "plain" as const, how: "" };
const indirect = { say: "indirect" as const, how: "" };
const pay: FactDetail = { kind: "pay", fromK: 250, topK: 300, ...plain };
const seat: FactDetail = { kind: "seat", company: "Kestrelmead Labs", function: "Engineering", level: "VP", startYear: 2021, endYear: null, held: "now", newMove: false, ...indirect };
const earlier: FactDetail = { ...seat, startYear: 2015, endYear: 2018, held: "before" };
const finalist: FactDetail = {
  kind: "candidacy",
  company: "Ashgrove Systems",
  function: "Sales",
  level: "C-level",
  year: 2022,
  stage: "finalist",
  reason: "client chose someone else",
  ...indirect,
};
const london: FactDetail = { kind: "relocation", cities: ["London"], ...indirect };
const filler = "Lovely chat, warm and funny, keeps bees and talks about them with real joy.";

describe("the word scan", () => {
  it("passes a note that carries its companies, years, pay and city in words it can see", () => {
    expect(scan(`Mina expects about $275k. ${filler}`, [pay])).toEqual([]);
    expect(scan(`Joined Kestrelmead Labs in 2021, Head of Engineering there. ${filler}`, [seat])).toEqual([]);
    expect(scan(`Was at Kestrelmead Labs 2015 to 2018. ${filler}`, [earlier])).toEqual([]);
    expect(scan(`Got down to the last two for the CRO job at Ashgrove Systems in 2022. ${filler}`, [finalist])).toEqual([]);
    expect(scan(`Happy to move to the UK, sister lives in Hackney. ${filler}`, [london])).toEqual([]);
    expect(scan(`Two-eighty is her number. ${filler}`, [{ ...pay, say: "indirect" }])).toEqual([]);
  });

  it("finds a planned company, year, pay figure or city that is missing", () => {
    expect(kinds(scan(`Joined Kestrelmead in 2021, Head of Engineering. ${filler}`, [seat]))).toEqual(["missing company"]);
    expect(kinds(scan(`Was at Kestrelmead Labs until 2018. ${filler}`, [earlier]))).toEqual(["missing year"]);
    expect(kinds(scan(`Mina expects about $310k. ${filler}`, [pay]))).toEqual(["missing pay"]);
    expect(kinds(scan(`Two-eighty is her number. ${filler}`, [pay]))).toEqual(["missing pay"]);
    expect(kinds(scan(`Would move for family. ${filler}`, [london]))).toEqual(["missing relocation"]);
  });

  it("finds a company, place, year or pay figure the plan does not give", () => {
    expect(kinds(scan(`Now at Garnet Works. ${filler}`, []))).toEqual(["added company"]);
    expect(kinds(scan(`Grew up near Brooklyn. ${filler}`, []))).toEqual(["added place"]);
    expect(kinds(scan(`Back from Lisbon. ${filler}`, [london]))).toEqual(["missing relocation", "added place"]);
    expect(kinds(scan(`Talked about her 2019 garden. ${filler}`, []))).toEqual(["added year"]);
    expect(kinds(scan(`Comp around $320k. ${filler}`, []))).toEqual(["added pay"]);
  });
});

describe("pay figures", () => {
  it("reads dollar figures and ranges in thousands, and ignores revenue in millions", () => {
    expect(payFigures("expects $275k, or $250-280k, maybe $290,000").sort()).toEqual([250, 275, 280, 290]);
    expect(payFigures("revenue of $10-50M")).toEqual([]);
  });
});
