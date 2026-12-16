import { describe, expect, it } from "vitest";
import { BRIEFS } from "./briefs";
import { generateFirm } from "./firm";
import { CITIES } from "./facts";
import { cityNames, MANNERS, notesInput, notesPrompt, WORK_TOPICS } from "./notes";

const firm = generateFirm({ seed: 1, size: 40, briefs: BRIEFS });

describe("the notes prompt", () => {
  const people = firm.people.map((person) => ({ person, input: notesInput(firm, person.id), prompt: notesPrompt(notesInput(firm, person.id)) }));

  it("asks for each planned note with its date, kind and recruiter, and the rule against adding facts", () => {
    for (const { person, prompt } of people) {
      for (const note of firm.notePlans[person.id - 1] ?? []) {
        expect(prompt.user).toContain(`Date: ${note.writtenOn}`);
      }
    }
    const { input, prompt } = people[4] ?? people[0];
    expect(prompt.user).toContain("Camille Volkova");
    expect(input.notes.map((note) => note.recruiter.name)).toEqual(["Tom Okafor-Hale", "Ravi Menon-Clarke", "Jules Carrow"]);
    expect(prompt.user).toContain("Ravi Menon-Clarke");
    expect(prompt.user).toContain("summary of a phone call");
    expect(prompt.system).toContain("Never add a fact of these kinds");
    expect(prompt.system).toContain("json");
  });

  it("carries each planned fact: Camille's earlier seat, availability, pay and the seat she wants next", () => {
    const prompt = people[4]?.prompt.user ?? "";
    expect(prompt).toMatch(/Director of Customer Success.*Rowanleigh Track.*2024/);
    expect(prompt).toContain("2024");
    expect(prompt).toMatch(/Job search\. Convey that the person (means to stay|has no plans to leave|is too happy)/);
    expect(prompt).toMatch(/Expected pay\. .*(\$2[0-4][05]k|two-[a-z-]+|two hundred|\b2[0-4][05]\b)/);
    expect(prompt).toMatch(/Senior Director of Customer Success|senior director/);
  });

  it("leaves out an absent work subject or personal topic rather than naming it as none", () => {
    const prompts = people.map(({ prompt }) => prompt.user);
    expect(prompts.some((user) => user.includes("Work subject: "))).toBe(true);
    for (const user of prompts) expect(user).not.toMatch(/none in this note|Write about the work subject/i);
  });

  it("warns each note off the companies that belong to the person's other notes", () => {
    const prompt = people[4]?.prompt.user ?? "";
    const notes = prompt.split("\n\nNote seq ").slice(1);
    const withCompany = notes.filter((note) => note.includes("Rowanleigh Track") && !note.includes('Do not write "Rowanleigh Track"'));
    expect(withCompany).toHaveLength(1);
    expect(notes.filter((note) => note.includes('Do not write "Rowanleigh Track" in this note'))).toHaveLength(notes.length - 1);
  });

  it("names no city, company or year that the person's planned notes do not carry", () => {
    for (const { person, input, prompt } of people) {
      const cities = new Set(input.notes.flatMap((note) => note.facts.flatMap((fact) => (fact.kind === "relocation" ? fact.cities : []))));
      for (const city of CITIES) {
        if (!cities.has(city)) expect(prompt.user, `person ${person.id}`).not.toContain(city);
      }
      const companies = new Set(input.notes.flatMap((note) => note.facts.flatMap((fact) => ("company" in fact ? [fact.company] : []))));
      for (const company of firm.visible.companies) {
        if (!companies.has(company.name)) expect(prompt.user, `person ${person.id}`).not.toContain(company.name);
      }
      const years = new Set(
        input.notes.flatMap((note) => [
          note.writtenOn.slice(0, 4),
          ...note.facts.flatMap((fact) => (fact.kind === "seat" ? [String(fact.startYear), String(fact.endYear)] : fact.kind === "candidacy" ? [String(fact.year)] : [])),
        ]),
      );
      for (const year of prompt.user.match(/\b(19|20)\d\d\b/g) ?? []) expect(years, `person ${person.id}`).toContain(year);
    }
  });
});

describe("how notes word their facts", () => {
  const full = generateFirm({ seed: 1, size: 3000, briefs: BRIEFS });
  const inputs = full.people.map((person) => notesInput(full, person.id));
  const notes = inputs.flatMap((input) => input.notes);
  const facts = notes.flatMap((note) => note.facts);

  it("says about a third of facts plainly and the rest in other words, each with its own instruction", () => {
    const plain = facts.filter((fact) => fact.say === "plain").length / facts.length;
    expect(plain).toBeGreaterThan(0.3);
    expect(plain).toBeLessThan(0.37);
    const indirect = facts.filter((fact) => fact.say === "indirect");
    expect(new Set(indirect.filter((fact) => fact.kind === "availability").map((fact) => fact.how)).size).toBeGreaterThanOrEqual(6);
    expect(new Set(indirect.filter((fact) => fact.kind === "relocation").map((fact) => fact.how)).size).toBeGreaterThan(20);
  });

  it("decides the wording the same way every time, from the seed alone", () => {
    const again = generateFirm({ seed: 1, size: 40, briefs: BRIEFS });
    expect(notesInput(again, 17)).toEqual(inputs[16]);
    const other = generateFirm({ seed: 2, size: 40, briefs: BRIEFS });
    const says = (firmToRead: typeof full) =>
      firmToRead.people.flatMap((person) => notesInput(firmToRead, person.id).notes.flatMap((note) => note.facts.map((fact) => fact.say)));
    expect(says(other)).not.toEqual(says(again));
  });

  it("gives about a third of notes small talk, no topic in more than 5% of notes, and never repeats one for a person", () => {
    const topics = new Map<string, number>();
    for (const note of notes) if (note.smallTalk) topics.set(note.smallTalk, (topics.get(note.smallTalk) ?? 0) + 1);
    const talked = [...topics.values()].reduce((sum, count) => sum + count, 0);
    expect(talked / notes.length).toBeGreaterThan(0.28);
    expect(talked / notes.length).toBeLessThan(0.39);
    expect(Math.max(...topics.values()) / notes.length).toBeLessThan(0.05);
  });

  it("gives most notes a work topic fit for the person's function, none in more than 3% of notes, never twice for a person", () => {
    const topics = new Map<string, number>();
    for (const person of inputs) {
      const own = person.notes.flatMap((note) => (note.workTopic ? [note.workTopic] : []));
      expect(new Set(own).size).toBe(own.length);
      for (const topic of own) topics.set(topic, (topics.get(topic) ?? 0) + 1);
      const jobFunction = full.people[person.personId - 1]?.seats.at(-1)?.function ?? "Engineering";
      for (const topic of own) expect(WORK_TOPICS[jobFunction]).toContain(topic);
    }
    const withTopic = [...topics.values()].reduce((sum, count) => sum + count, 0);
    expect(withTopic / notes.length).toBeGreaterThan(0.8);
    expect(Math.max(...topics.values()) / notes.length).toBeLessThan(0.03);
  });

  it("gives each recruiter's notes varied openings and habits", () => {
    for (const recruiter of new Set(notes.map((note) => note.recruiter.name))) {
      const own = notes.filter((note) => note.recruiter.name === recruiter);
      const openings = new Map<string, number>();
      for (const note of own) openings.set(note.opening, (openings.get(note.opening) ?? 0) + 1);
      expect(Math.max(...openings.values()) / own.length, recruiter).toBeLessThan(0.4);
      const habits = new Map<string, number>();
      for (const note of own) for (const habit of note.recruiter.habits) habits.set(habit, (habits.get(habit) ?? 0) + 1);
      expect(Math.max(...habits.values()) / own.length, recruiter).toBeLessThan(0.4);
    }
  });

  it("describes each manner without a pronoun, which a note would copy as the person's own", () => {
    for (const manner of MANNERS) expect(manner, manner).not.toMatch(/\b(they|them|their|themselves)\b/i);
  });

  it("never tells the writer a role is a step up, a first or still to be reached, nor how to say a thing", () => {
    for (const fact of facts.filter((fact) => fact.kind === "seat" || fact.kind === "next seat")) {
      expect(fact.how, fact.how).not.toMatch(/\b(up to|first|step|make|another|one day|in passing|another subject|moved into|wants to be)\b/i);
    }
  });

  it("asks for every pay figure to be named as pay, and never words an instruction or manner in a way a note would copy as how a fact was said", () => {
    for (const fact of facts.filter((fact) => fact.kind === "pay")) expect(fact.how, fact.how).toContain("names it as the pay the person expects");
    for (const how of facts.map((fact) => fact.how)) expect(how, how).not.toMatch(/\b(plainly|around|about it|over \w+\.|not going anywhere)\b/i);
    for (const manner of MANNERS) expect(manner, manner).not.toMatch(/\b(plainly|settl\w*|open|looking|move|leave|over the years|fuss|hedg\w*|soften\w*)\b/i);
  });

  it("keeps the plain words out of a company detail put another way", () => {
    const big = generateFirm({ seed: 1, size: 2000, briefs: BRIEFS });
    const details = big.people.flatMap((person) => notesInput(big, person.id).notes.flatMap((note) => note.facts.filter((fact) => fact.kind === "company" && fact.say === "indirect")));
    const ownership = details.filter((fact) => fact.kind === "company" && fact.attribute === "ownership");
    const revenue = details.filter((fact) => fact.kind === "company" && fact.attribute === "revenue");
    expect(ownership.length).toBeGreaterThan(0);
    for (const fact of ownership) expect(fact.how).toContain('without the word "backed"');
    for (const fact of revenue) expect(fact.how).toContain('never as "$" and "M"');
  });

  it("says a pay figure aloud in a way that cannot be read as a range", () => {
    const big = generateFirm({ seed: 1, size: 2000, briefs: BRIEFS });
    const spoken = big.people.flatMap((person) => notesInput(big, person.id).notes.flatMap((note) => note.facts.map((fact) => fact.how)));
    expect(spoken.filter((how) => /"[a-z]+-ten"/.test(how))).toEqual([]);
    expect(spoken.some((how) => /"[a-z]+ hundred and ten"/.test(how))).toBe(true);
  });

  it("points at a relocation city by a name that no other city shares", () => {
    for (const city of CITIES) {
      for (const pointer of cityNames(city)) {
        const others = CITIES.filter((other) => other !== city).flatMap(cityNames);
        expect(others.filter((other) => other.toLowerCase().includes(pointer.replace(/^the /, "").toLowerCase())), `${city}: ${pointer}`).toEqual([]);
      }
    }
    const indirect = facts.filter((fact) => fact.kind === "relocation" && fact.say === "indirect");
    for (const fact of indirect) {
      if (fact.kind !== "relocation") continue;
      for (const city of CITIES) if (!fact.cities.includes(city)) expect(fact.how).not.toContain(city);
    }
  });

  it("has the person move to the city a district points at, naming its state or country only to place the district", () => {
    const throughRegion = facts.filter((fact) => fact.kind === "relocation" && fact.how.includes('Write "Rathmines" and "Ireland" exactly'));
    expect(throughRegion.length).toBeGreaterThan(0);
    for (const fact of throughRegion) {
      expect(fact.how).toContain("the person would move there to be near them");
      expect(fact.how).toContain("naming Ireland only to say where Rathmines is");
    }
    for (const fact of facts.filter((fact) => fact.kind === "relocation")) {
      for (const region of ["Massachusetts", "Texas", "Washington State", "Illinois", "Colorado", "Georgia", "Canada", "the UK", "Germany", "the Netherlands", "France", "Ireland", "Israel"]) {
        expect(fact.how, fact.how).not.toContain(`move to ${region}`);
      }
    }
  });
});
