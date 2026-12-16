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
const scan = (text: string, facts: FactDetail[]) => scanNote(text, note(facts), { name: "Mina Brennan", pronoun: "she" }, companies);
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
const filler = "Warm and funny, keeps bees and talks about them with real joy.";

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

  it("takes the other pronoun as a relative's when a move points at a city through that relative", () => {
    const felix = { name: "Felix Moreau", pronoun: "he" } as const;
    const scanFelix = (text: string, facts: FactDetail[]) => kinds(scanNote(`${text} ${filler}`, note(facts), felix, companies));
    expect(scanFelix("Felix would move to Hackney, in the UK, where his grown-up daughter lives, to be near her.", [london])).toEqual([]);
    expect(scanFelix("His sister lives in Hackney, in the UK, and he'd move there for her as well.", [london])).toEqual(["added pronoun"]);
    expect(kinds(scan("Her brother lives in Hackney, in the UK, and Mina would move there to be near him.", [london]))).toEqual([]);
    expect(scanFelix("His sister lives in Hackney, in the UK, and she would move there to be near her.", [london])).toEqual(["added pronoun"]);
    expect(scanFelix("Felix would move to Hackney, in the UK, to be near her.", [london])).toEqual(["added pronoun"]);
    expect(scanFelix("His sister is his biggest fan and he talks to her often.", [])).toEqual(["added pronoun"]);
    expect(scanFelix("His sister lives in Hackney, and Felix would move there if the role suits her.", [london])).toEqual(["added pronoun"]);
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

describe("the word scan's wording rules", () => {
  it("finds a note that says how a fact was said", () => {
    for (const text of ["Wants VP Sales next, said it plainly.", "Expects $275k, no hedging.", "Settled and not looking, said flat out.", "Gave $275k without blinking.", "Bootstrapped, she mentioned that plainly.", "Settled, said it straight.", "Settled, plain as that.", "Happy to say so plainly.", "Expects 225, gave that without any hesitation.", "Venture-backed, a detail she mentioned lightly.", "645, put it out there early, no dance around it.", "Expects 610, which he mentioned easily enough.", "Expects 590, and stated it without embellishment."]) {
      expect(kinds(scan(`${text} ${filler}`, [])), text).toContain("added wording");
    }
    expect(kinds(scan(`She plainly enjoys the work. ${filler}`, []))).toEqual([]);
  });

  it("finds a note that ends on itself or the call rather than the person", () => {
    for (const text of ["Nothing more to add.", "The note ends there.", "Sparse notes.", "No agenda behind the call.", "Noted for the file.", "Nothing further to note.", "Just logging it."]) {
      expect(kinds(scan(`${filler} ${text}`, [])), text).toContain("added wording");
    }
  });

  it("finds a note whose last sentence is about the call, the note or the recruiter", () => {
    for (const text of ["Lovely chat all the same!", "No f/u needed right now, prob one to keep on the radar.", "Very happy to have reconnected.", "I took a detailed record of what she said.", "An instructive conversation, in all.", "The tone throughout was formal and composed.", "She was gd on the call, def one to remember.", "Easy, generous conversation!"]) {
      expect(kinds(scan(`${filler} ${text}`, [])), text).toContain("added ending");
    }
    expect(kinds(scan(`The call ran long. ${filler}`, []))).toEqual([]);
    expect(kinds(scan(`${filler} She spent much of our chat praising her team.`, []))).toEqual([]);
    expect(kinds(scan(`${filler} She was straightforward about the limits of her own knowledge, which I take as a sign of confidence.`, []))).toEqual([]);
  });

  it("finds instructions copied into a note, and a word kept for facts used as colour", () => {
    for (const text of ["No current employer named here.", "Collects jazz records - a small thing, one sentence on it.", "That title sat naturally inside his account of the work.", "Expects four-fifteen and names that as his salary.", "Dashes everywhere in how she thinks.", "She finished several of the recruiter's sentences."]) {
      expect(kinds(scan(`${filler} ${text} ${filler}`, [])), text).toContain("added leak");
    }
    expect(kinds(scan(`On spending she holds a settled view. ${filler}`, []))).toContain("added wording");
  });

  it("finds a note where the recruiter writes about themselves by name", () => {
    const byTom = { ...note([]), recruiter: { name: "Tom Okafor-Hale", style: "", habits: [] } };
    const mina = { name: "Mina Brennan", pronoun: "she" } as const;
    expect(kinds(scanNote(`Mina asked what the point was before Tom could finish the question. ${filler}`, byTom, mina, companies))).toContain("added leak");
    expect(kinds(scanNote(`Mina asked what the point was before I could finish the question. ${filler}`, byTom, mina, companies))).toEqual([]);
  });

  it("finds facts written as labelled fields", () => {
    expect(kinds(scan(`Summary: call with Mina.\nImpression: sharp. ${filler}`, []))).toContain("added leak");
    expect(kinds(scan(`${filler} Next role: a VP job. Search: settled and not looking.`, []))).toContain("added leak");
    expect(kinds(scan(`Personal: sings in a choir. ${filler}`, []))).toEqual([]);
  });

  it("finds a wanted role put as over a function", () => {
    expect(kinds(scan(`Wants to be vice president next, over engineering. ${filler}`, []))).toContain("added wording");
  });

  it("finds a job-search phrase about place", () => {
    expect(kinds(scan(`Not going anywhere, she says. ${filler}`, []))).toContain("added wording");
    expect(kinds(scan(`Staying put for now. ${filler}`, []))).toContain("added wording");
    expect(kinds(scan(`He has no plans to go anywhere. ${filler}`, []))).toContain("added wording");
    expect(kinds(scan(`She asked whether the search was going anywhere useful. ${filler}`, []))).toEqual([]);
  });

  it("finds a wanted role put as a job search, unless the note's own plan says the person is actively looking", () => {
    for (const text of [
      "She is seeking a senior director level role in engineering.",
      "For her next role, she is seeking a VP of Finance position.",
      "It seems she is seeking to lead sales at senior director level.",
      "She is looking for a VP Finance role next.",
      "She is hunting for a new job in sales.",
      "She is searching for a CFO position.",
      "The next role she seeks is a senior vice president's position in charge of engineering.",
      "What she is seeking next is a director-level role within engineering.",
    ]) {
      expect(kinds(scan(`${text} ${filler}`, [])), text).toEqual(["added seeking"]);
    }
    for (const text of [
      "She is seeking clarity on every point.",
      "Her people are not forever seeking sign-offs.",
      "Treats a miss as a shared problem instead of hunting for someone to blame.",
      "Its shares trade on the market.",
      "She looks for judgement over polish when hiring.",
      "Settled and not looking.",
      "She is not hunting for a role, though she would take a call.",
      "She has no intention of seeking other roles at present.",
      "Hunting for a post is not something she is doing.",
      "What she looks for in a role is room to build.",
      "She looks for people who can argue a position.",
      "She looks for engineers for two open roles.",
      "She didn't come in looking for a new role.",
      "She can't be looking for a new role yet.",
      "She was a candidate in our search for the VP Sales role.",
    ]) {
      expect(kinds(scan(`${text} ${filler}`, [])), text).toEqual([]);
    }
    const active: FactDetail = { kind: "availability", availability: "actively looking", ...plain };
    expect(kinds(scan(`She is actively looking, seeking a senior director role in engineering. ${filler}`, [active]))).toEqual([]);
    expect(kinds(scan(`She is seeking a senior director role in engineering. ${filler}`, [{ ...active, availability: "open" }]))).toEqual(["added seeking"]);
  });

  it("finds a person's name, a company or a title written in lower case", () => {
    expect(kinds(scan(`mina expects $275k as her pay. ${filler}`, [pay]))).toEqual(["added case"]);
    expect(kinds(scan(`Mina brennan expects $275k as her pay. ${filler}`, [pay]))).toEqual(["added case"]);
    expect(kinds(scan(`Joined kestrelmead labs in 2021, Head of Engineering there. ${filler}`, [seat]))).toEqual(["added case"]);
    expect(kinds(scan(`Joined Kestrelmead Labs in 2021, head of engineering there. ${filler}`, [seat]))).toEqual(["added case"]);
    expect(kinds(scan(`Mina joined Kestrelmead Labs in 2021, Head of Engineering there. ${filler}`, [seat]))).toEqual([]);
  });

  it("finds a fact worded another way that is also given in its plain words", () => {
    const revenue: FactDetail = { kind: "company", company: "Kestrelmead Labs", attribute: "revenue", value: "over $500M", worksThere: true, ...indirect };
    expect(kinds(scan(`Kestrelmead Labs does more than half a billion a year in sales. ${filler}`, [revenue]))).toEqual([]);
    expect(kinds(scan(`Kestrelmead Labs does more than half a billion a year in sales, over $500M in revenue. ${filler}`, [revenue]))).toEqual(["added plain words"]);
    expect(kinds(scan(`Her pay, two-eighty, and that is $280k. ${filler}`, [{ ...pay, say: "indirect" }]))).toEqual(["added plain words"]);
    const settled: FactDetail = { kind: "availability", availability: "settled", ...indirect };
    expect(kinds(scan(`Too happy in her job to think of leaving. ${filler}`, [settled]))).toEqual([]);
    expect(kinds(scan(`Too happy in her job to think of leaving, so settled. ${filler}`, [settled]))).toEqual(["added plain words"]);
  });

  it("finds revenue put another way with an amount that is not one of its band's ends", () => {
    const revenue = (value: string): FactDetail => ({ kind: "company", company: "Kestrelmead Labs", attribute: "revenue", value, worksThere: true, ...indirect });
    const cases: [string, string, string[]][] = [
      ["$10-50M", "Kestrelmead Labs does between ten and fifty million dollars a year in sales.", []],
      ["$10-50M", "Kestrelmead Labs brings in between ten and fifteen million dollars a year in sales.", ["missing revenue"]],
      ["$10-50M", "Kestrelmead Labs does between ten million and fifty million dollars a year in sales.", []],
      ["$10-50M", "Kestrelmead Labs does somewhere between twenty and thirty million dollars a year.", ["missing revenue"]],
      ["$10-50M", "Kestrelmead Labs does between $20 and $50 million a year.", ["missing revenue"]],
      ["$10-50M", "Kestrelmead Labs does between ten and twenty-five million dollars a year in sales.", ["missing revenue"]],
      ["$50-100M", "Kestrelmead Labs does between fifty and a hundred million dollars a year in sales.", []],
      ["$50-100M", "Kestrelmead Labs does between fifty and eighty million dollars a year in sales.", ["missing revenue"]],
      ["$100-500M", "Kestrelmead Labs does between a hundred and five hundred million dollars a year in sales.", []],
      ["$100-500M", "Kestrelmead Labs does between one hundred and five hundred million dollars a year in sales.", []],
      ["$100-500M", "Kestrelmead Labs does between a hundred and fifty and five hundred million dollars a year.", ["missing revenue"]],
      ["$100-500M", "Kestrelmead Labs does between a hundred and a hundred and fifty million dollars a year.", ["missing revenue"]],
      ["under $10M", "Kestrelmead Labs' sales are not yet ten million dollars a year.", []],
      ["over $500M", "Kestrelmead Labs does more than half a billion dollars a year in sales.", []],
      ["over $500M", "Kestrelmead Labs does more than five hundred million dollars a year in sales.", []],
      ["over $500M", "Kestrelmead Labs does more than five hundred and fifty million dollars a year.", ["missing revenue"]],
    ];
    for (const [value, text, expected] of cases) expect(kinds(scan(`${text} ${filler}`, [revenue(value)])), text).toEqual(expected);
    expect(kinds(scan(`Kestrelmead Labs does between ten and fifteen million dollars a year in sales. ${filler}`, [{ ...revenue("$10-50M"), say: "plain" }]))).not.toContain("missing revenue");
  });

  it("lets a company detail said plainly use its own words beside one said another way, once", () => {
    const company = (name: string, attribute: "stage" | "ownership", value: string, say: "plain" | "indirect"): FactDetail => ({ kind: "company", company: name, attribute, value, worksThere: true, say, how: "" });
    const listed = company("Kestrelmead Labs", "stage", "Public", "plain");
    const traded = company("Kestrelmead Labs", "ownership", "public", "indirect");
    expect(kinds(scan(`Kestrelmead Labs is publicly listed, its shares trade on the stock market. ${filler}`, [listed, traded]))).toEqual([]);
    expect(kinds(scan(`Kestrelmead Labs is publicly listed and publicly traded. ${filler}`, [listed, traded]))).toEqual(["added plain words"]);
    const vc = company("Kestrelmead Labs", "ownership", "venture-backed", "plain");
    const funded = company("Ashgrove Systems", "ownership", "venture-backed", "indirect");
    expect(kinds(scan(`Ashgrove Systems is funded by venture capital. Then the venture-backed Kestrelmead Labs. ${filler}`, [funded, vc]))).toEqual([]);
    expect(kinds(scan(`Ashgrove Systems is VC-backed. Then the venture-backed Kestrelmead Labs. ${filler}`, [funded, vc]))).toEqual(["added plain words"]);
    const lateStage = company("Kestrelmead Labs", "stage", "Series D+", "plain");
    const roundC = company("Ashgrove Systems", "stage", "Series C", "indirect");
    expect(kinds(scan(`Ashgrove Systems has raised its C round; Kestrelmead Labs is Series D or later. ${filler}`, [roundC, lateStage]))).toEqual([]);
    expect(kinds(scan(`Ashgrove Systems is Series C; Kestrelmead Labs is Series D+. ${filler}`, [roundC, lateStage]))).toEqual(["added plain words"]);
  });

  it("lets a company detail said plainly claim its words only in a sentence that names its own company and not the other one", () => {
    const company = (name: string, attribute: "stage" | "ownership", value: string, say: "plain" | "indirect"): FactDetail => ({ kind: "company", company: name, attribute, value, worksThere: true, say, how: "" });
    const vc = company("Kestrelmead Labs", "ownership", "venture-backed", "plain");
    const funded = company("Ashgrove Systems", "ownership", "venture-backed", "indirect");
    expect(kinds(scan(`Kestrelmead Labs and Ashgrove Systems are both venture-backed. ${filler}`, [funded, vc]))).toEqual(["added plain words"]);
    expect(kinds(scan(`Ashgrove Systems, funded by venture capital, then the venture-backed Kestrelmead Labs. ${filler}`, [funded, vc]))).toEqual(["added plain words"]);
    expect(kinds(scan(`Ashgrove Systems is venture-backed; Kestrelmead Labs runs on money from venture capital funds. ${filler}`, [funded, vc]))).toEqual(["added plain words"]);
    const roundB = company("Kestrelmead Labs", "stage", "Series B", "plain");
    const raisedB = company("Ashgrove Systems", "stage", "Series B", "indirect");
    expect(kinds(scan(`Kestrelmead Labs and Ashgrove Systems each closed a Series B. ${filler}`, [roundB, raisedB]))).toEqual(["added plain words"]);
    expect(kinds(scan(`Kestrelmead Labs closed a Series B. Ashgrove Systems has raised its B round. ${filler}`, [roundB, raisedB]))).toEqual([]);
    const listed = company("Kestrelmead Labs", "stage", "Public", "plain");
    const traded = company("Ashgrove Systems", "ownership", "public", "indirect");
    expect(kinds(scan(`Ashgrove Systems is publicly listed, and so is Kestrelmead Labs, as I said. ${filler}`, [listed, traded]))).toEqual(["added plain words"]);
  });

  it("does not take a company's first word inside a city's other name as that company", () => {
    const sanFrancisco: FactDetail = { kind: "relocation", cities: ["San Francisco"], ...indirect };
    const scanWith = (text: string, facts: FactDetail[]) => scanNote(text, note(facts), { name: "Mina Brennan", pronoun: "she" }, [...companies, "Ashbury Solutions"]);
    expect(kinds(scanWith(`Her sister lives in Haight-Ashbury and she would move there. ${filler}`, [sanFrancisco]))).toEqual([]);
    expect(kinds(scanWith(`Her sister lives in Haight-Ashbury and she would move there; Ashbury came up too. ${filler}`, [sanFrancisco]))).toEqual(["added company"]);
    expect(kinds(scanWith(`Her sister lives in Haight-Ashbury and she would move there, near Ashbury Solutions. ${filler}`, [sanFrancisco]))).toEqual(["added company"]);
    expect(kinds(scanWith(`Her sister lives in Haight-Ashbury and she would move there; she admires Haight-Ashbury Solutions. ${filler}`, [sanFrancisco]))).toEqual(["added company"]);
  });
});

describe("pay figures", () => {
  it("reads dollar figures and ranges in thousands, and ignores revenue in millions", () => {
    expect(payFigures("expects $275k, or $250-280k, maybe $290,000").sort()).toEqual([250, 275, 280, 290]);
    expect(payFigures("revenue of $10-50M")).toEqual([]);
  });
});
