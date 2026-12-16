import { describe, expect, it } from "vitest";
import type { FactDetail, NoteInput } from "./notes";
import { payFigures, scanNote } from "./notes-scan";

const companies = ["Kestrelmead Labs", "Ashgrove Systems", "Garnet Works"];
const note = (facts: FactDetail[]): NoteInput => ({
  seq: 1,
  writtenOn: "2026-05-04",
  kind: "call",
  recruiter: { name: "Dana Whitlock", style: "terse", habits: [] },
  facts,
  workTopic: null,
  smallTalk: null,
  manner: "calm and measured",
  opening: "Open with the person's first name.",
});
const scan = (text: string, facts: FactDetail[]) => scanNote(text, note(facts), "she", companies);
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
    expect(kinds(scan(`Would move to be near family in Santa Monica. ${filler}`, []))).toEqual(["added place"]);
    expect(kinds(scan(`A useful conversation in fifteen minutes. ${filler}`, []))).toEqual(["added time"]);
    expect(kinds(scan(`The half hour flew by. ${filler}`, []))).toEqual(["added time"]);
    expect(kinds(scan(`A really enjoyable hour with her. ${filler}`, []))).toEqual(["added time"]);
    expect(kinds(scan(`That made for a warm hour. ${filler}`, []))).toEqual(["added time"]);
    expect(kinds(scan(`Anyone paged at an awkward hour has the context. ${filler}`, []))).toEqual([]);
    expect(kinds(scan(`Mina builds his own plans. ${filler}`, []))).toEqual(["added pronoun"]);
  });

  it("finds the writer's instructions or stage directions copied into a note", () => {
    expect(kinds(scan(`Mentioned in passing while on another subject that she runs reviews weekly. ${filler}`, []))).toEqual(["added leak"]);
    expect(kinds(scan(`Wants to lead sales next, without naming the title itself. ${filler}`, []))).toEqual(["added leak", "added leak"]);
    expect(kinds(scan(`Comp: not discussed. ${filler}`, []))).toEqual(["added leak"]);
    expect(kinds(scan(`Nothing personal. ${filler}`, []))).toEqual(["added leak"]);
    expect(kinds(scan(`Catch-up, not a search conversation. No company, no title mentioned. ${filler}`, []))).toEqual(["added leak", "added leak", "added leak"]);
    expect(kinds(scan(`Then, in brackets, said she would not chase it. ${filler}`, []))).toEqual(["added leak"]);
    expect(kinds(scan(`No work topic today. Every sentence was short and complete. ${filler}`, []))).toEqual(["added leak", "added leak"]);
    expect(kinds(scan(`Content where she is; semicolon — sharp. Nothing else of note. ${filler}`, []))).toEqual(["added leak", "added leak"]);
    expect(kinds(scan(`She trusts the ones كانت with a caveat. ${filler}`, []))).toEqual(["added leak"]);
    expect(kinds(scan(`“Plan the undo” — her words… -> fine, café → résumé £. ${filler}`, []))).toEqual([]);
    expect(kinds(scan(`Mina, curious. One-word sentence. Typos everywhere, sorry. ${filler}`, []))).toEqual(["added leak", "added leak"]);
  });

  it("finds wording that frames a level as one the person has not reached", () => {
    for (const text of [
      "Wants to make vice president in product.",
      "Her next step is to senior director, in sales.",
      "Looking for a first director title in finance.",
      "Would like to run marketing as its chief one day.",
      "Ready for the step up to VP.",
    ]) {
      expect(kinds(scan(`${text} ${filler}`, [])), text).toEqual(["added promotion"]);
    }
    for (const text of [
      "Wants to run product next as a vice president.",
      "First call with her; wants to lead sales as a senior director.",
      "Make no mistake, she knows finance. Wants the top finance job, reporting to the CEO.",
      "We reached out about a VP role.",
    ]) {
      expect(kinds(scan(`${text} ${filler}`, [])), text).toEqual([]);
    }
  });
});

describe("pay figures", () => {
  it("reads dollar figures and ranges in thousands, and ignores revenue in millions", () => {
    expect(payFigures("expects $275k, or $250-280k, maybe $290,000").sort()).toEqual([250, 275, 280, 290]);
    expect(payFigures("revenue of $10-50M")).toEqual([]);
  });
});
