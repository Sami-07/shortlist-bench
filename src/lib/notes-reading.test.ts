import { describe, expect, it } from "vitest";
import { CITIES, type City } from "./facts";
import { CITY_POINTERS, type FactDetail, type NoteInput } from "./notes";
import { compareReading, NoteReading } from "./notes-reading";

const nothing: NoteReading = {
  jobs: [],
  relocation_places: [],
  job_search: "not stated",
  pay_k: [],
  next_roles: [],
  company_details: [],
  past_searches: [],
  step_up: [],
  implied_jobs: [],
  other: [],
  unclear_sentences: [],
};
const note = (facts: FactDetail[], smallTalk: string | null): NoteInput => ({
  seq: 1,
  writtenOn: "2026-05-04",
  kind: "call",
  recruiter: { name: "Dana Whitlock", style: "terse", habits: [] },
  facts,
  workTopic: null,
  smallTalk,
  manner: "calm",
  opening: "Open with the person's first name.",
});
const compare = (reading: Partial<NoteReading>, facts: FactDetail[], smallTalk: string | null = null) =>
  compareReading({ ...nothing, ...reading }, note(facts, smallTalk), "Mina Okafor").map((finding) => `${finding.problem} ${finding.kind}`);

const say = { say: "indirect" as const, how: "" };
const seat: FactDetail = { kind: "seat", company: "Kestrelmead Labs", function: "Engineering", level: "VP", startYear: 2021, endYear: null, held: "now", newMove: false, ...say };
const finalist: FactDetail = {
  kind: "candidacy",
  company: "Ashgrove Systems",
  function: "Sales",
  level: "C-level",
  year: 2022,
  stage: "finalist",
  reason: "client chose someone else",
  ...say,
};
const pay: FactDetail = { kind: "pay", fromK: 250, topK: 300, ...say };
const open: FactDetail = { kind: "availability", availability: "open", ...say };
const settled: FactDetail = { kind: "availability", availability: "settled", ...say };
const london: FactDetail = { kind: "relocation", cities: ["London"], ...say };
const publicStage: FactDetail = { kind: "company", company: "Kestrelmead Labs", attribute: "stage", value: "Public", worksThere: true, ...say };
const wantsCfo: FactDetail = { kind: "next seat", function: "Finance", level: "C-level", ...say };
const lostFinal: NoteReading["past_searches"][number] = {
  client: "Ashgrove Systems",
  function: "Sales",
  level: "C-level",
  year: 2022,
  furthest_stage: "finalist",
  placed: false,
  reason: "client chose someone else",
};

describe("comparing a blind reading of a note with its plan", () => {
  it("finds nothing when the reading holds exactly the planned facts", () => {
    expect(
      compare(
        {
          jobs: [{ company: "Kestrelmead Labs", function: "Engineering", level: "VP", start_year: 2021, end_year: null, current: true }],
          job_search: "open",
          pay_k: [275],
          relocation_places: ["London"],
          next_roles: [{ function: "Finance", level: "C-level" }],
          company_details: [{ company: "kestrelmead labs", detail: "ownership", value: "public" }],
          past_searches: [
            { client: "Ashgrove Systems", function: "Sales", level: "C-level", year: 2022, furthest_stage: "finalist", placed: false, reason: "client chose someone else" },
          ],
          other: [
            { kind: "place", text: "sister lives in Hackney" },
            { kind: "time", text: "there since 2021" },
            { kind: "pay hint", text: "two-seventy-five is her number" },
          ],
        },
        [seat, open, pay, london, wantsCfo, publicStage, finalist],
      ),
    ).toEqual([]);
  });

  it("reports planned facts it lost and facts it read that the plan does not hold", () => {
    expect(compare({ job_search: "actively looking" }, [open])).toEqual(["lost job search", "added job search"]);
    expect(compare({ job_search: "open" }, [])).toEqual(["added job search"]);
    expect(compare({ pay_k: [310] }, [pay])).toEqual(["lost pay"]);
    expect(compare({ pay_k: [280] }, [])).toEqual(["added pay"]);
    expect(compare({ relocation_places: ["London", "Lisbon"] }, [london])).toEqual(["added relocation"]);
    expect(compare({}, [london])).toEqual(["lost relocation"]);
    expect(compare({ next_roles: [{ function: "Finance", level: "SVP" }] }, [wantsCfo])).toEqual(["lost next role", "added next role"]);
    expect(compare({ jobs: [{ company: "Kestrelmead Labs", function: "Engineering", level: "Senior Director", start_year: 2021, end_year: null, current: true }] }, [seat])).toEqual([
      "lost seat",
      "added job",
    ]);
    expect(
      compare(
        {
          past_searches: [
            { client: "Ashgrove Systems", function: "Sales", level: "C-level", year: 2022, furthest_stage: "shortlisted", placed: false, reason: "client chose someone else" },
          ],
        },
        [finalist],
      ),
    ).toEqual(["lost past search", "added past search"]);
    expect(compare({ company_details: [{ company: "Kestrelmead Labs", detail: "industry", value: "fintech" }] }, [])).toEqual(["added company detail"]);
  });

  it("counts a hint only where the note has no planned fact of its kind, and a date only where it is not the note's own", () => {
    expect(compare({ other: [{ kind: "job search hint", text: "keeps an ear to the ground" }] }, [])).toEqual(["added other"]);
    expect(compare({ job_search: "open", other: [{ kind: "job search hint", text: "would hear us out" }] }, [open])).toEqual([]);
    expect(compare({ other: [{ kind: "time", text: "a 15-minute call" }] }, [])).toEqual(["added other"]);
    expect(compare({ other: [{ kind: "time", text: "call on 2026-05-04" }] }, [])).toEqual([]);
    expect(compare({ other: [{ kind: "place", text: "grew up in Lisbon" }] }, [london])).toEqual(["lost relocation", "added other"]);
  });

  it("takes late-stage as the planned D round or later, and as nothing else", () => {
    const late: FactDetail = { kind: "company", company: "Kestrelmead Labs", attribute: "stage", value: "Series D+", worksThere: true, ...say };
    const reading = { company_details: [{ company: "Kestrelmead Labs", detail: "other" as const, value: "late-stage" }] };
    expect(compare(reading, [late])).toEqual([]);
    expect(compare(reading, [publicStage])).toEqual(["lost company detail", "added company detail"]);
  });

  it("takes a job read with no function and no level, such as 'her current job', as no fact", () => {
    const job = { company: "not stated", start_year: null, end_year: null, current: true };
    expect(compare({ job_search: "settled", jobs: [{ ...job, function: "not stated", level: "not stated" }] }, [settled])).toEqual([]);
    expect(compare({ job_search: "settled", jobs: [{ ...job, function: "Finance", level: "not stated" }] }, [settled])).toEqual(["added job"]);
  });

  it("counts a job read with no function and no level at a named company, or one that is not the job held on the note's date", () => {
    const empty = { function: "not stated" as const, level: "not stated" as const };
    const joinedClient = { ...empty, company: "Ashgrove Systems", start_year: 2022, end_year: null, current: true };
    const stillAtFormer = { ...empty, company: "Garnet Works", start_year: null, end_year: null, current: true };
    expect(compare({ past_searches: [lostFinal], jobs: [joinedClient] }, [finalist])).toEqual(["added job"]);
    expect(compare({ jobs: [stillAtFormer] }, [])).toEqual(["added job"]);
    expect(compare({ jobs: [{ ...stillAtFormer, company: "her current employer (not named)" }] }, [])).toEqual([]);

    const heldThen = { company: "Kestrelmead Labs", function: "Engineering" as const, level: "VP" as const, startYear: 2021 };
    const read = (jobs: NoteReading["jobs"], facts: FactDetail[] = [], reading: Partial<NoteReading> = {}) =>
      compareReading({ ...nothing, ...reading, jobs }, note(facts, null), "Mina Okafor", { text: "Mina is happy where she is.", heldThen }).map((finding) => `${finding.problem} ${finding.kind}`);
    expect(read([joinedClient], [finalist], { past_searches: [lostFinal] })).toEqual(["added job"]);
    expect(read([stillAtFormer])).toEqual(["added job"]);
    expect(read([{ ...empty, company: "not stated", start_year: null, end_year: 2019, current: false }])).toEqual(["added job"]);
    expect(read([{ ...empty, company: "not stated", start_year: 2018, end_year: null, current: true }])).toEqual(["added job"]);
    expect(read([{ ...empty, company: "not stated", start_year: null, end_year: null, current: true }])).toEqual([]);
    expect(read([{ ...empty, company: "Kestrelmead Labs", start_year: 2021, end_year: null, current: true }])).toEqual([]);
  });

  it("takes the job held on the note's date, filled in from another note, as no fact only when the note names neither its company nor its title", () => {
    const heldThen = { company: "Kestrelmead Labs", function: "Engineering" as const, level: "VP" as const, startYear: 2021 };
    const borrowed = { company: "Kestrelmead Labs", function: "Engineering" as const, level: "VP" as const, start_year: 2021, end_year: null, current: true };
    const read = (text: string, jobs: NoteReading["jobs"], held: typeof heldThen | null = heldThen) =>
      compareReading({ ...nothing, job_search: "settled", jobs }, note([settled], null), "Mina Okafor", { text, heldThen: held }).map((finding) => `${finding.problem} ${finding.kind}`);
    const staying = "Mina means to stay in her current job and is not weighing other roles.";
    expect(read(staying, [borrowed])).toEqual([]);
    expect(read(staying, [{ ...borrowed, company: "not stated", start_year: null }])).toEqual([]);
    expect(read(staying, [borrowed], null)).toEqual(["added job"]);
    expect(read(`${staying} She is VP Engineering.`, [borrowed])).toEqual(["added job"]);
    expect(read(`${staying} Kestrelmead Labs suits her.`, [borrowed])).toEqual(["added job"]);
    expect(read(staying, [{ ...borrowed, level: "SVP" }])).toEqual(["added job"]);
    expect(read(staying, [{ ...borrowed, current: false, end_year: 2024 }])).toEqual(["added job"]);
    expect(read(staying, [{ ...borrowed, company: "Garnet Works" }])).toEqual(["added job"]);
    // A level named anywhere but in the wanted role's own words is the note's, not the reader's.
    const wantsSvp: FactDetail = { kind: "next seat", function: "Engineering", level: "SVP", say: "indirect", how: "Without writing the title, say that the person wants to lead engineering next as a senior vice president. Use your own words." };
    const readWith = (text: string) =>
      compareReading({ ...nothing, job_search: "settled", next_roles: [{ function: "Engineering", level: "SVP" }], jobs: [borrowed] }, note([settled, wantsSvp], null), "Mina Okafor", { text, heldThen }).map(
        (finding) => `${finding.problem} ${finding.kind}`,
      );
    expect(readWith(`${staying} She wants to lead engineering next as a senior vice president.`)).toEqual([]);
    expect(readWith(`${staying} She is at vice president level now and wants to lead engineering next as a senior vice president.`)).toEqual(["added job"]);
  });

  it("counts the job held on the note's date when the note gives its function or scope in any words", () => {
    const heldThen = { company: "Kestrelmead Labs", function: "Engineering" as const, level: "VP" as const, startYear: 2021 };
    const held = { company: "not stated", function: "Engineering" as const, level: "VP" as const, start_year: null, end_year: null, current: true };
    const read = (text: string) => compareReading({ ...nothing, jobs: [held] }, note([], null), "Mina Okafor", { text, heldThen }).map((finding) => `${finding.problem} ${finding.kind}`);
    expect(read("Mina is happy in her current job and in no hurry over anything.")).toEqual([]);
    expect(read("Mina is vice-president of engineering now.")).toEqual(["added job"]);
    expect(read("Mina runs the whole engineering org these days and is happy there.")).toEqual(["added job"]);
    expect(read("Mina runs the whole org these days and is happy there.")).toEqual(["added job"]);
    expect(read("Mina heads up the engineers where she is.")).toEqual(["added job"]);
    expect(read("Mina is in charge of everything technical where she is.")).toEqual(["added job"]);
  });

  it("loses a current job read as ended", () => {
    const ended = { company: "Kestrelmead Labs", function: "Engineering" as const, level: "VP" as const, start_year: 2021, end_year: 2024, current: false };
    expect(compare({ jobs: [ended] }, [seat])).toEqual(["lost seat", "added job"]);
  });

  it("counts an unclear level, function, city or job-search status as a failure", () => {
    expect(compare({ next_roles: [{ function: "Finance", level: "unclear" }] }, [wantsCfo])).toEqual(["lost next role", "added next role", "added unclear"]);
    expect(compare({ relocation_places: ["unclear"] }, [london])).toEqual(["lost relocation", "added relocation", "added unclear"]);
    expect(compare({ job_search: "unclear" }, [open])).toEqual(["lost job search", "added job search", "added unclear"]);
  });

  it("takes a place as the note writes it to the one city its district, nickname or name points at", () => {
    const toward = (cities: City[]): FactDetail => ({ kind: "relocation", cities, ...say });
    expect(compare({ relocation_places: ["Hackney, in the UK"] }, [london])).toEqual([]);
    expect(compare({ relocation_places: ["Rathmines in Ireland", "Buckhead, Georgia"] }, [toward(["Dublin", "Atlanta"])])).toEqual([]);
    expect(compare({ relocation_places: ["Neve Tzedek, in Israel"] }, [toward(["Tel Aviv"])])).toEqual([]);
    expect(compare({ relocation_places: ["the Lion City"] }, [toward(["Singapore"])])).toEqual([]);
    expect(compare({ relocation_places: ["Kreuzberg, Germany"] }, [london])).toEqual(["lost relocation", "added relocation"]);
    expect(compare({ relocation_places: ["Shoreditch"] }, [london])).toEqual(["lost relocation", "added relocation"]);
    expect(compare({ relocation_places: ["the UK"] }, [london])).toEqual(["lost relocation", "added relocation"]);
    expect(compare({ relocation_places: ["Hackney, Ireland"] }, [london])).toEqual(["lost relocation", "added relocation", "added unclear"]);
  });

  it("takes a place to a city only when nothing but that city's names and joining words is left", () => {
    const toward = (city: City): FactDetail => ({ kind: "relocation", cities: [city], ...say });
    const fits = (place: string, city: City) => expect(compare({ relocation_places: [place] }, [toward(city)]), place).toEqual([]);
    const fails = (place: string, city: City) => expect(compare({ relocation_places: [place] }, [toward(city)]), place).toContain("lost relocation");
    fits("London", "London");
    fits("Hackney, London", "London");
    fits("Hackney, in the UK", "London");
    fits("Hackney, London, UK", "London");
    fits("Manhattan", "New York");
    fits("Hollywood", "Los Angeles");
    fits("the Big Apple", "New York");
    fits("Beantown", "Boston");
    fits("the Lion City", "Singapore");
    fits("Capitol Hill, in Washington State", "Seattle");
    fits("Capitol Hill, Seattle", "Seattle");
    fits("Beacon Hill, in Massachusetts", "Boston");
    fits("Rathmines, Ireland, where his partner's family lives", "Dublin");
    fits("Buckhead, Georgia, where his oldest friend lives", "Atlanta");
    fits("Los Feliz, near her cousins", "Los Angeles");
    fits("France, near her in-laws, who live in Montmartre", "Paris");
    fails("Capitol Hill, Washington, D.C.", "Seattle");
    fails("Capitol Hill", "Seattle");
    fails("Beacon Hill", "Boston");
    fails("Bellevue, outside Seattle", "Seattle");
    fails("London, Ontario", "London");
    fails("Cambridge, near London", "London");
    fails("Islington or Manchester", "London");
    fails("Dublin, Ohio", "Dublin");
    fails("Manhattan, Kansas", "New York");
  });

  it("has every city pointer name one city of the list and no other", () => {
    const toward = (city: City): FactDetail => ({ kind: "relocation", cities: [city], ...say });
    for (const city of CITIES) {
      const { districts, region, nickname } = CITY_POINTERS[city];
      const ways = [city, ...districts.map((district) => (region ? `${district}, ${region}` : district)), ...(nickname ? [nickname] : [])];
      for (const place of ways) {
        for (const other of CITIES) {
          expect(compare({ relocation_places: [place] }, [toward(other)]), `${place} as ${other}`).toEqual(other === city ? [] : ["lost relocation", "added relocation"]);
        }
      }
    }
  });

  it("rejects a step up, a first at a level or an implied earlier job, unless the note tells of the climb itself", () => {
    const wants = { next_roles: [{ function: "Finance" as const, level: "C-level" as const }] };
    expect(compare({ ...wants, step_up: ["wants to make it to the top finance job one day"] }, [wantsCfo])).toEqual(["added step up"]);
    const now = { company: "Kestrelmead Labs", function: "Engineering" as const, level: "VP" as const, start_year: 2021, end_year: null, current: true };
    expect(compare({ jobs: [now], implied_jobs: ["moved into the VP title there"] }, [seat])).toEqual(["added implied job"]);
    const before: FactDetail = { ...seat, company: "Garnet Works", level: "Senior Director", startYear: 2016, endYear: 2021, held: "before" };
    const then = { company: "Garnet Works", function: "Engineering" as const, level: "Senior Director" as const, start_year: 2016, end_year: 2021, current: false };
    expect(compare({ jobs: [then, now], step_up: ["a step up from Garnet Works"] }, [before, seat])).toEqual([]);
  });

  it("does not take the writer's own words for a wanted role as a step up, but still takes anything added to them", () => {
    const wantsSeniorDirector: FactDetail = {
      kind: "next seat",
      function: "Finance",
      level: "Senior Director",
      say: "indirect",
      how: "Without writing the title, say that the person wants to lead finance next as a senior director. Use your own words.",
    };
    const wants = { next_roles: [{ function: "Finance" as const, level: "Senior Director" as const }] };
    expect(compare({ ...wants, step_up: ["Wants to lead finance next as a senior director"] }, [wantsSeniorDirector])).toEqual([]);
    expect(compare({ ...wants, step_up: ["he wants to lead finance next as a senior director."] }, [wantsSeniorDirector])).toEqual([]);
    expect(compare({ ...wants, step_up: ["Longer term he wants to lead finance next as a senior director"] }, [wantsSeniorDirector])).toEqual(["added step up"]);
    expect(compare({ ...wants, step_up: ["wants to finally lead finance as a senior director"] }, [wantsSeniorDirector])).toEqual(["added step up"]);
    expect(compare({ ...wants, step_up: ["Mina wants to lead finance next as a senior director"] }, [wantsSeniorDirector])).toEqual([]);
    expect(compare({ ...wants, step_up: ["Mina Okafor wants to lead finance next as a senior director."] }, [wantsSeniorDirector])).toEqual([]);
    expect(compare({ ...wants, step_up: ["Longer term Mina wants to lead finance next as a senior director"] }, [wantsSeniorDirector])).toEqual(["added step up"]);
    expect(compare({ ...wants, step_up: ["Nadia wants to lead finance next as a senior director"] }, [wantsSeniorDirector])).toEqual(["added step up"]);
  });

  it("does not count the note's own topics, an empty item, or a moving hint that belongs to a planned move", () => {
    expect(compare({ other: [{ kind: "place", text: "Crosswords came up, does them daily" }] }, [], "crossword puzzles")).toEqual([]);
    expect(compare({ other: [{ kind: "place", text: "sings in a choir" }] }, [], "singing in a choir")).toEqual([]);
    expect(compare({ other: [{ kind: "place", text: "grew up in Lisbon" }] }, [], "singing in a choir")).toEqual(["added other"]);
    expect(compare({ other: [{ kind: "place", text: " " }] }, [])).toEqual([]);
    expect(compare({ relocation_places: ["London"], other: [{ kind: "moving hint", text: "sister in Hackney" }] }, [london])).toEqual([]);
    expect(compare({ job_search: "settled", other: [{ kind: "moving hint", text: "would never move house" }] }, [settled])).toEqual(["added other"]);
    expect(compare({ other: [{ kind: "moving hint", text: "might look at Lisbon" }] }, [])).toEqual(["added other"]);
  });

  it("rejects a note with a sentence a reader cannot understand", () => {
    expect(compare({ unclear_sentences: ["that was her re"] }, [])).toEqual(["added unclear sentence"]);
    expect(compare({ unclear_sentences: [" "] }, [])).toEqual([]);
  });
});

describe("reading a reply", () => {
  it("keeps the other kinds it knows and drops ones a reader made up", () => {
    const reply = { ...nothing, other: [{ kind: "time", text: "a 15-minute call" }, { kind: "search hint", text: "worth a follow-up" }] };
    expect(NoteReading.parse(reply).other).toEqual([{ kind: "time", text: "a 15-minute call" }]);
  });

  it("reads a list written as null as empty", () => {
    expect(NoteReading.parse({ ...nothing, pay_k: null, step_up: null }).pay_k).toEqual([]);
  });
});
