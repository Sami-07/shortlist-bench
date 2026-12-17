import { OPEN_WITH_NAME, type FactDetail, type NotesInput } from "./notes";
import { MIN_WORDS } from "./notes-write-check";

// What a rewrite is told, after the whole first-write prompt: one line per problem the checks
// found in the previous write. A line never quotes the plain words of a fact meant to be put
// another way, so it cannot hand the writer the words it must avoid. Empty when no problem has a
// line.
export function correction(input: NotesInput, problems: string[]): string {
  const lines = problems.flatMap((problem) => correctionLine(problem, problems, input));
  if (lines.length === 0) return "";
  return `\n\nThese notes were written once before, and a check sent them back. Write all ${input.notes.length} notes again, keeping to everything above, and this time:\n${[...new Set(lines)].map((line) => `- ${line}`).join("\n")}`;
}

// The planned fact a reading's added fact of each kind may be a misreading of. A relocation is
// quoted in the note's own words, which the word scan has already checked.
const PLANNED_AS: Record<string, FactDetail["kind"]> = {
  job: "seat",
  "past search": "candidacy",
  "job search": "availability",
  "next role": "next seat",
  "company detail": "company",
  pay: "pay",
};

// The line for one problem, as the checks wrote it (see checkWrite), or none. `problems` is the
// whole write's list: a lost job that also reads back as an added one at the same company gets
// only the added one's line, which says which part read back wrong.
function correctionLine(problem: string, problems: string[], input: NotesInput): string[] {
  const first = input.name.split(" ")[0] ?? input.name;
  const pronouns = input.pronoun === "she" ? "she/her" : "he/him";
  const factsOf = (seq: string) => input.notes.find((note) => String(note.seq) === seq)?.facts ?? [];
  const jobsOf = (seq: string) => factsOf(seq).flatMap((fact) => (fact.kind === "seat" || fact.kind === "candidacy" ? [fact] : []));
  const readAt = (company: string, detail: string) => detail.toLowerCase().includes(` at ${company.toLowerCase()}`);

  // Problems with the reply as a whole.
  const length = problem.match(/^note (\d+) has (\d+) words$/);
  // Terse voices wrote notes with no work subject or personal topic far too short, write after
  // write. It asks for the 50 words every length line starts at, not the MIN_WORDS that rejects a
  // note, and for more of what adds no fact: more of what the person did invited new work facts.
  if (length && Number(length[2]) < MIN_WORDS) {
    return [`Note ${length[1]} had ${length[2]} words, and every note needs at least 50 whatever the voice: write it to its length line with more of the recruiter's impression of ${first} and the tone of the talk, adding no fact.`];
  }
  if (length) return [`Note ${length[1]} had ${length[2]} words: keep it to its length line.`];
  if (problem.startsWith("expected note_")) return ["The reply did not hold every note: reply with exactly the keys asked for."];

  const found = problem.match(/^note (\d+): (added|lost|missing) ([a-z ]+?): ([\s\S]*)$/);
  if (!found) return [];
  const [, seq = "", change = "", kind = "", detail = ""] = found;
  const note = `Note ${seq}`;

  // A planned fact that did not come across.
  if (change === "lost" && (kind === "seat" || kind === "past search")) {
    const fact = jobsOf(seq).find((fact) => {
      if (fact.kind === "seat") return detail === `${fact.level} ${fact.function} at ${fact.company}`;
      return detail.startsWith(`${fact.company} ${fact.year} `);
    });
    const misread = `note ${seq}: added ${kind === "seat" ? "job" : kind}: `;
    if (fact && problems.some((other) => other.startsWith(misread) && readAt(fact.company, other))) return [];
  }
  if (change === "missing" && kind === "company") {
    return [`Note ${seq} did not write the company name "${detail}" exactly: write it letter for letter as given, never shortened or misspelt.`];
  }
  if ((change === "missing" || change === "lost") && kind === "pay") {
    return [`In note ${seq}, the pay did not come across as its one figure: give exactly the figure its wording instruction names, written the way it says, with no other figure or range.`];
  }
  if (change === "missing" && kind === "revenue") {
    return [`In note ${seq}, the company's yearly sales came across as "${detail}": give exactly the amounts its wording instruction names, with no narrower range and no other figure.`];
  }
  if (change !== "added" || kind === "unclear") {
    const fact = { seat: "job", unclear: "level, function, city or job-search status" }[kind] ?? kind;
    const named = ["company", "year", "relocation"].includes(kind) ? ` (${detail})` : "";
    return [`In note ${seq}, the ${fact}${named} its facts give did not come across: convey it as its wording instruction says, so that a careful reader takes it in exactly one way.`];
  }

  // Something the note added: its wording, or a fact its plan does not give.
  // A lowercase voice kept writing the first name in lower case, most often as the note's first word.
  if (kind === "case" && detail === first.toLowerCase()) {
    const opensWithName = input.notes.find((entry) => String(entry.seq) === seq)?.opening === OPEN_WITH_NAME;
    const where = opensWithName ? "as the note's first word too" : `and do not begin the note with ${first}'s name`;
    return [`${note} wrote "${detail}" for "${first}": write "${first}" with its capital letter every time, ${where}.`];
  }
  if (kind === "case") {
    return [`${note} wrote "${detail}" without its capital letters: names of people and companies, and titles, keep them, even in a lowercase voice.`];
  }
  if (kind === "pronoun" || detail === "the recruiter" || detail.startsWith("the recruiter's name")) {
    return [`${note} wrote "${detail}": ${first} is ${pronouns}, and the recruiter writes the note as I, never by name or as "the recruiter".`];
  }
  if (kind === "plain words") {
    return [`${note} used "${detail}" for a fact it was told to put another way: follow that fact's wording instruction alone.`];
  }
  if (kind === "unclear sentence") {
    return [`${note} has a sentence a reader cannot follow on a first read: "${detail}". Put it another way, as clear, complete English.`];
  }
  if (kind === "ending") return [`${note} ended on "${detail}": end it on ${first}, the work or the plans.`];
  if (kind === "seeking") {
    const instead = factsOf(seq).some((fact) => fact.kind === "next seat")
      ? `give the role ${first} wants next only as the role ${input.pronoun} wants, with no hint of a search`
      : `leave it out, as this note gives no role ${first} wants next`;
    return [`${note} wrote "${detail}", which reads as ${first} hunting for a job, and nothing in its facts says so: ${instead}.`];
  }
  // A job or past search at a planned company that read back added is a misreading of the planned
  // one: the line names which parts differ, as the rest came across.
  if (kind === "job" || kind === "past search") {
    const planned = jobsOf(seq).find((fact) => fact.kind === PLANNED_AS[kind] && readAt(fact.company, detail));
    if (planned) {
      const at = detail.toLowerCase().indexOf(` at ${planned.company.toLowerCase()}`);
      const title = detail.slice(0, at);
      const [stage = "", ...reason] = detail.slice(at + ` at ${planned.company}, `.length).split(", ");
      const ofRole = kind === "job" ? "" : " for the role";
      const off: string[] = [];
      if (!title.startsWith(`${planned.level} `)) off.push(`a different level${ofRole}`);
      if (!title.endsWith(` ${planned.function}`)) off.push(`a different function${ofRole}`);
      if (planned.kind === "candidacy" && stage !== planned.stage) off.push("a different furthest stage");
      if (planned.kind === "candidacy" && (reason.join(", ") || null) !== planned.reason) {
        off.push("a different reason it did not end in a placement");
      }
      let rest = "a different year";
      if (planned.kind === "seat") rest = "different years, or as held now when it ended or the other way round";
      else if (planned.reason === null) rest = "a different year, or as not placed";
      return [`In note ${seq}, the ${kind} at ${planned.company} read back with ${off.join(" and ") || rest}: give it as its wording instruction says, so that a careful reader takes it in exactly one way.`];
    }
  }
  if (kind === "relocation" || Object.hasOwn(PLANNED_AS, kind)) {
    if (factsOf(seq).some((fact) => fact.kind === PLANNED_AS[kind] && fact.say === "indirect")) {
      return [`${note} reads as giving a ${kind} other than the one its facts give: convey it as its wording instruction says, so that a careful reader takes it in exactly one way.`];
    }
    return [`${note} reads as giving ${kind} "${detail}", which is not what its facts give: leave it out or make it match them.`];
  }
  if (kind === "step up") {
    return [`${note} reads as framing a level as a step up for ${first}: "${detail}". Put a wanted role only as its wording instruction asks, never as a level ${first} has yet to reach.`];
  }
  const words = kind === "other" ? detail.replace(/^[a-z ]+: /, "") : detail;
  return [`${note} wrote "${words}", which is not among its facts or is ruled out above: leave it out or put it another way.`];
}
