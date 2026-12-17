import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answerKey, BRIEFS } from "./briefs";
import { runBenchmark } from "./bench";
import type { Database, PipelineDatabase, SiteDatabase } from "./db";
import { writeFirm, type Firm } from "./firm";
import { FUNNEL_SETTINGS, passHardFilters } from "./funnel";
import type { Criterion } from "./funnel-criteria";
import { readMisses, saveMisses, saveMissesAfterRun, workOutMisses } from "./misses";
import { saveNotes } from "./notes-store";
import type { WrittenNote } from "./notes-write-check";
import type { CriteriaTruth, SearchDetail } from "./search-detail";
import { openTestDatabases } from "../test-helpers/test-database";
import { fixture } from "../test-helpers/test-firm";
import { readRecords } from "./visible-record";

const t1 = BRIEFS.find((brief) => brief.id === "T1");
if (!t1) throw new Error("T1 is not a brief");
const rule = t1.rule;
const MEI = 3;
const STATED_PLAINLY =
  "Their record states plainly what the brief asks, yet this search missed them. It saves only its top 100, so how far down it ranked them is not known.";
const STALE = "The job the brief asks about is their newest, which is missing from their work history and headline: only a note tells of it.";
const KESTREL_RECORD = "Kestrel Labs (fintech, Series B, venture-backed, $10-50M revenue, 50 to 199 people, HQ New York)";
const KESTREL_LINE = "VP Engineering, Kestrel Labs (fintech, Series B, venture-backed, $10-50M revenue, 50 to 199 people, HQ New York), 2019 to 2022";

// T1 as a funnel reads it: years and industry are its hard filters.
const criteria: Criterion[] = [
  { kind: "structured", field: "years", value: ["2019-2022"], mustHave: true },
  { kind: "structured", field: "industry", value: ["fintech"], mustHave: true },
  { kind: "structured", field: "level", value: ["VP"], mustHave: true },
];

// Mei's profile is stale: her VP Engineering job at Kestrel Labs, from 2019, is her newest, and
// only a call summary tells of it. Her work history still shows her healthtech CTO job.
const stale = structuredClone(fixture);
const stalePerson = stale.people[MEI - 1];
const staleProfile = stale.visible.people[MEI - 1];
if (!stalePerson || !staleProfile) throw new Error("Mei is not in the fixture");
stalePerson.seats = [
  { function: "Engineering", level: "C-level", companyId: 3, startYear: 2015, endYear: 2019 },
  { function: "Engineering", level: "VP", companyId: 1, startYear: 2019, endYear: null },
];
staleProfile.workHistory = [{ companyId: 3, title: "CTO", startYear: 2015, endYear: null }];
stale.notePlans[MEI - 1] = [{ seq: 1, writtenOn: "2020-02-03", kind: "call", recruiter: 0, facts: [{ kind: "seat", seat: 2 }] }];
const MOVE_NOTE = "Mei moved over to Kestrel Labs last year to run eng as VP.";

describe("working out a pipeline's misses", () => {
  let owner: Kysely<Database>;
  let pipeline: Kysely<PipelineDatabase>;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ owner, pipeline, close } = await openTestDatabases());
  });
  afterEach(async () => {
    await close();
  });

  // The misses of a search, for this firm written to the database with these notes. A pipeline that
  // saves only its ranking has no detail.
  async function searchMisses(firm: Firm, ranking: number[], search: { detail: SearchDetail; truth?: CriteriaTruth } | null = null, notes: WrittenNote[] = []) {
    await writeFirm(owner, firm, BRIEFS);
    if (notes.length > 0) await saveNotes(owner, firm, MEI, notes);
    const key = answerKey(rule, firm);
    expect(key).toEqual([MEI]);
    const records = await readRecords(pipeline, key);
    const passing = search ? await passHardFilters(pipeline, search.detail.criteria, key) : new Set<number>();
    const funnel = search ? FUNNEL_SETTINGS : null;
    return workOutMisses({ rule, firm, ranking, answerKey: key, detail: search?.detail ?? null, truth: search?.truth ?? null, funnel, records, passHardFilters: passing });
  }
  const rankingMisses = (firm: Firm, ranking: number[]) => searchMisses(firm, ranking);

  it("finds no misses when everyone in the answer key is in the top 100", async () => {
    expect(await rankingMisses(fixture, [2, MEI, 1])).toEqual([]);
  });

  it("says the record states it plainly when the profile states the job plainly and the ranking is all the run saved", async () => {
    expect(await rankingMisses(fixture, [2, 1])).toEqual([
      {
        personId: MEI,
        name: "Mei Tanaka",
        headline: "CTO at Ochre Works",
        reason: "stated_plainly",
        detail: STATED_PLAINLY,
        evidence: [{ source: { kind: "profile" }, text: KESTREL_LINE }],
      },
    ]);
  });

  it("names a title variant when the past search the brief asks about is written in a variant title", async () => {
    const d5 = BRIEFS.find((brief) => brief.id === "D5");
    if (!d5?.rule.candidacy) throw new Error("D5 is not a brief about past searches");
    // Rosa was a finalist, not placed, in the firm's one past search, for a VP Product.
    const firm = structuredClone(fixture);
    firm.searches = [{ id: 1, function: "Product", level: "VP", companyId: 4, year: 2020 }];
    const rosa = firm.people[3];
    const rosaProfile = firm.visible.people[3];
    if (!rosa || !rosaProfile) throw new Error("Rosa is not in the fixture");
    rosa.candidacies = [{ searchId: 1, stage: "finalist", reason: "timing" }];
    const entry = (role: string) => [{ searchId: 1, year: 2020, text: `2020 · ${role} search for Umber Digital · final round, not placed: timing` }];
    const misses = async (role: string) => {
      rosaProfile.pastSearches = entry(role);
      await writeFirm(owner, firm, BRIEFS);
      const key = answerKey(d5.rule, firm);
      expect(key).toEqual([4]);
      const records = await readRecords(pipeline, key);
      return workOutMisses({ rule: d5.rule, firm, ranking: [1, 2], answerKey: key, detail: null, truth: null, funnel: null, records, passHardFilters: new Set() });
    };

    const [variant] = await misses("Head of Product");
    expect(variant?.reason).toBe("title_variant");
    expect(variant?.detail).toBe('The past search the brief asks about is written "Head of Product" in their past-search entry, not "VP Product".');
    expect(variant?.evidence).toEqual([{ source: { kind: "past_search", year: 2020 }, text: entry("Head of Product")[0]?.text }]);

    await close();
    ({ owner, pipeline, close } = await openTestDatabases());
    const [plain] = await misses("VP Product");
    expect(plain?.reason).toBe("stated_plainly");
  });

  it("counts a variant title only when it drops the function's name, for a brief that tests the function alone", async () => {
    const d6 = BRIEFS.find((brief) => brief.id === "D6");
    if (!d6?.rule.candidacy || d6.rule.candidacy.search.level !== undefined) throw new Error("D6 is not a brief about past searches of one function");
    // Rosa was screened, and lost over pay, in the firm's one past search, for a VP Customer Success.
    const firm = structuredClone(fixture);
    firm.searches = [{ id: 1, function: "Customer Success", level: "VP", companyId: 4, year: 2020 }];
    const rosa = firm.people[3];
    const rosaProfile = firm.visible.people[3];
    if (!rosa || !rosaProfile) throw new Error("Rosa is not in the fixture");
    rosa.candidacies = [{ searchId: 1, stage: "screened", reason: "compensation" }];
    const misses = async (role: string) => {
      rosaProfile.pastSearches = [{ searchId: 1, year: 2020, text: `${role}, Umber Digital, 2020. screened, not placed: comp` }];
      await writeFirm(owner, firm, BRIEFS);
      const key = answerKey(d6.rule, firm);
      expect(key).toEqual([4]);
      const records = await readRecords(pipeline, key);
      return workOutMisses({ rule: d6.rule, firm, ranking: [1, 2], answerKey: key, detail: null, truth: null, funnel: null, records, passHardFilters: new Set() });
    };

    expect((await misses("VP of Customer Success"))[0]?.reason).toBe("stated_plainly");
    await close();
    ({ owner, pipeline, close } = await openTestDatabases());
    expect((await misses("VP, CS"))[0]?.detail).toBe('The past search the brief asks about is written "VP, CS" in their past-search entry, not "VP Customer Success".');
  });

  it("names a title variant when the job's row is not written in its plain title", async () => {
    const firm = structuredClone(fixture);
    const row = firm.visible.people[MEI - 1]?.workHistory[0];
    if (!row) throw new Error("Mei has no first row");
    row.title = "Head of Engineering";

    const [miss] = await rankingMisses(firm, [2, 1]);
    expect(miss?.reason).toBe("title_variant");
    expect(miss?.detail).toBe('The job the brief asks about is written "Head of Engineering" in their work history, not "VP Engineering".');
    expect(miss?.evidence).toEqual([{ source: { kind: "profile" }, text: KESTREL_LINE.replace("VP Engineering", "Head of Engineering") }]);
  });

  it("says when a fact the brief tests is only in a note, and quotes the note with its date", async () => {
    const firm = structuredClone(fixture);
    const kestrel = firm.visible.companies[0];
    if (!kestrel) throw new Error("Kestrel Labs is not in the fixture");
    kestrel.stage = null;
    firm.notePlans[MEI - 1] = [{ seq: 1, writtenOn: "2021-06-14", kind: "note", recruiter: 0, facts: [{ kind: "company", companyId: 1, attribute: "stage" }] }];
    const note = "Kestrel Labs just closed its Series B, Mei says.";

    const [miss] = await searchMisses(firm, [2, 1], null, [{ seq: 1, text: note }]);
    expect(miss?.reason).toBe("note_only");
    expect(miss?.detail).toBe("Only a note states the funding stage of Kestrel Labs.");
    expect(miss?.evidence).toEqual([
      { source: { kind: "profile" }, text: KESTREL_LINE.replace("Series B, ", "") },
      { source: { kind: "note", date: "2021-06-14" }, text: note },
    ]);
  });

  it("quotes only the sentence of a note that tells of the job, with the whole note beside it", async () => {
    const note = "Mei talked about hiring. She joined Kestrel Labs as VP of Engineering in 2019 and holds that title now. Kestrel Labs is growing fast.";
    const [miss] = await searchMisses(stale, [2, 1], null, [{ seq: 1, text: note }]);
    expect(miss?.reason).toBe("stale_title");
    expect(miss?.evidence[0]).toEqual({
      source: { kind: "note", date: "2020-02-03" },
      text: "She joined Kestrel Labs as VP of Engineering in 2019 and holds that title now.",
      wholeNote: note,
    });
  });

  it("names a stale title before evidence only in a note, and quotes the note and the company's record", async () => {
    const [miss] = await searchMisses(stale, [2, 1], null, [{ seq: 1, text: MOVE_NOTE }]);
    expect(miss?.reason).toBe("stale_title");
    expect(miss?.headline).toBe("CTO at Ochre Works");
    expect(miss?.evidence).toEqual([
      { source: { kind: "note", date: "2020-02-03" }, text: MOVE_NOTE },
      { source: { kind: "company", name: "Kestrel Labs" }, text: KESTREL_RECORD },
    ]);
  });

  it("says a funnel's hard filters kept someone out, and that their newest job, only in a note, is missing from their profile", async () => {
    await writeFirm(owner, stale, BRIEFS);
    expect(await passHardFilters(pipeline, criteria, [2, MEI])).toEqual(new Set([2]));

    const detail: SearchDetail = { criteria, lanes: { structured: [2], notes: [1] }, checked: [] };
    const [miss] = await searchMisses(stale, [2, 1], { detail }, [{ seq: 1, text: MOVE_NOTE }]);
    expect(miss?.reason).toBe("hard_filter");
    expect(miss?.detail).toBe(
      'None of their work-history rows passes the funnel\'s hard filters ("Years 2019 to 2022" and "Industry fintech"), so the search by profile fields ' +
        `could not return them, and the search of notes and text did not rank them in its first 500. ${STALE}`,
    );
  });

  it("says a funnel ranked someone below the cutoff when one of its searches found them, with how it ranked them", async () => {
    const detail: SearchDetail = { criteria, lanes: { structured: [2], notes: [1, MEI] }, checked: [] };
    const [miss] = await searchMisses(stale, [2, 1], { detail }, [{ seq: 1, text: MOVE_NOTE }]);
    expect(miss?.reason).toBe("below_cutoff");
    expect(miss?.detail).toBe("Found by the search of notes and text, which ranked them 2nd, but they fell below the first 100 of the final ranking.");
  });

  it("says a funnel ranked someone below the cutoff when neither of its searches ranked them as deep as the run's settings keep", async () => {
    await writeFirm(owner, fixture, BRIEFS);
    const detail: SearchDetail = { criteria, lanes: { structured: [2], notes: [1] }, checked: [] };
    const records = await readRecords(pipeline, [MEI]);
    const passing = await passHardFilters(pipeline, criteria, [MEI]);
    const funnel = { structuredDepth: 150, notesDepth: 120 };
    const [miss] = workOutMisses({ rule, firm: fixture, ranking: [2, 1], answerKey: [MEI], detail, truth: null, funnel, records, passHardFilters: passing });
    expect(miss?.reason).toBe("below_cutoff");
    expect(miss?.detail).toBe("The search by profile fields did not rank them in its first 150, nor the search of notes and text in its first 120, so they were not in the final ranking.");
  });

  it("lists someone in the top 100 whose check failed them on a must-have they meet, and no one the check judged rightly", async () => {
    const checked = (pass: boolean[]) => [
      {
        personId: MEI,
        rank: 3,
        rerankScore: 0.5,
        outcome: "checked" as const,
        problem: null,
        results: pass.map((passed) => ({ pass: passed, quote: null, source: null, partId: null, unproven: false })),
        passesMustHaves: pass.every(Boolean),
      },
    ];
    const lanes = { structured: [2, MEI], notes: [1] };
    const wrong = { detail: { criteria, lanes, checked: checked([true, false, true]) }, truth: [{ personId: MEI, truth: [true, true, true] }] };
    expect(await searchMisses(fixture, [2, 1, MEI], wrong)).toEqual([
      {
        personId: MEI,
        name: "Mei Tanaka",
        headline: "CTO at Ochre Works",
        reason: "check_wrong",
        detail: 'The criteria check failed them on "Industry fintech", which they meet, so it ranked them 3rd, below everyone who passed.',
        evidence: [{ source: { kind: "profile" }, text: KESTREL_LINE }],
      },
    ]);

    await close();
    ({ owner, pipeline, close } = await openTestDatabases());
    const unknown = { ...wrong, truth: [{ personId: MEI, truth: [true, null, true] }] };
    expect(await searchMisses(fixture, [2, 1, MEI], unknown)).toEqual([]);
  });
});

describe("saving a run's misses", () => {
  let owner: Kysely<Database>;
  let pipeline: Kysely<PipelineDatabase>;
  let site: Kysely<SiteDatabase>;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ owner, pipeline, site, close } = await openTestDatabases());
    await writeFirm(owner, fixture, BRIEFS);
  });
  afterEach(async () => {
    await close();
  });

  // A finished Keyword run of T1 whose saved ranking left Mei out.
  async function runMissingMei(): Promise<number> {
    const runId = await runBenchmark({ owner, pipeline }, { briefs: BRIEFS.filter((brief) => brief.id === "T1"), pipelines: ["keyword"], commit: "abc123", people: null });
    await sql`update bench.result set ranked_person_ids = '{2,1}' where run_id = ${runId}`.execute(owner);
    return runId;
  }

  it("saves each miss with its reason and evidence, for the site to read", async () => {
    const runId = await runMissingMei();
    expect(await saveMisses({ owner, pipeline }, runId, fixture)).toBe(1);
    expect(await readMisses(site, runId, "T1", "keyword")).toEqual([
      {
        personId: MEI,
        name: "Mei Tanaka",
        headline: "CTO at Ochre Works",
        reason: "stated_plainly",
        detail: STATED_PLAINLY,
        evidence: [{ source: { kind: "profile" }, text: KESTREL_LINE }],
      },
    ]);
  });

  it("works a run's misses out again in place, leaving other runs' misses alone", async () => {
    const first = await runMissingMei();
    const second = await runMissingMei();
    await saveMisses({ owner, pipeline }, first, fixture);
    await saveMisses({ owner, pipeline }, second, fixture);
    await saveMisses({ owner, pipeline }, second, fixture);

    expect(await readMisses(site, first, "T1", "keyword")).toHaveLength(1);
    expect(await readMisses(site, second, "T1", "keyword")).toHaveLength(1);
  });

  it("logs, without throwing, that the run is saved and how to work its misses out again when they cannot be", async () => {
    const runId = await runMissingMei();
    await sql`update bench.run set status = 'failed' where id = ${runId}`.execute(owner);
    const logged: string[] = [];
    expect(await saveMissesAfterRun({ owner, pipeline }, runId, fixture, (line) => logged.push(line))).toBe(false);
    expect(logged).toEqual([
      `Run ${runId} is saved, but its misses could not be worked out: Run ${runId} is failed, not finished, so it has no misses to work out. Work them out again with: pnpm bench:misses ${runId}`,
    ]);

    await sql`update bench.run set status = 'finished' where id = ${runId}`.execute(owner);
    expect(await saveMissesAfterRun({ owner, pipeline }, runId, fixture, (line) => logged.push(line))).toBe(true);
    expect(logged.at(-1)).toBe("Saved 1 misses with their reasons and evidence.");
  });

  it("refuses a run that is not finished, or whose record has changed since it ran", async () => {
    const runId = await runMissingMei();
    await sql`update bench.run set status = 'failed' where id = ${runId}`.execute(owner);
    await expect(saveMisses({ owner, pipeline }, runId, fixture)).rejects.toThrow(`Run ${runId} is failed, not finished`);

    await sql`update bench.run set status = 'finished' where id = ${runId}`.execute(owner);
    await owner.insertInto("visible.chunk").values({ person_id: 1, kind: "past_search", body: "Amara Okafor · VP Sales · past search · 2020\nA new line" }).execute();
    await expect(saveMisses({ owner, pipeline }, runId, fixture)).rejects.toThrow(`The chunks or embeddings have changed since run ${runId}`);
  });
});
