import { CITIES } from "./facts";
import { cityNames, type NoteInput } from "./notes";

// A fact a note states that its plan does not give ("added"), or a planned fact it does not state
// in the words this scan can see ("missing").
export type ScanFinding = { problem: "added" | "missing"; kind: string; detail: string };

// Places outside the firm's cities, or regions that point at several of them.
const OTHER_PLACES = [
  "Europe", "Asia", "America", "the States", "the US", "USA", "California", "East Coast", "West Coast", "Dubai",
  "Sydney", "Tokyo", "Mumbai", "Bangalore", "Hong Kong", "Zurich", "Madrid", "Lisbon", "Stockholm", "Copenhagen", "Munich",
  "Barcelona", "Milan", "Vancouver", "Montreal", "Miami", "Portland", "Scotland", "Spain", "Italy", "Portugal", "India", "Japan",
  "Australia", "Mexico", "Brazil", "Florida", "New Jersey", "Santa Monica", "Silver Lake", "Marina Bay", "Tiong Bahru", "Bay Area",
];

const LEVEL_WORDS = /\b(director|vice president|vp|svp|chief|c-level|c-suite|head of|cxo|cto|cpo|cro|cmo|cfo|cco)\b/i;
const LEVEL_NAME = "(?:the |a |an )?(?:director|senior|vp|vice|svp|chief|c-level|c-suite|head)";
const PROMOTION_WORDS = new RegExp(
  `\\b(?:promot(?:ed|ion)|step(?:ping)? up|next step (?:is |would be |being )?(?:to|into|up)|mov(?:e|ing) up|one day|some ?day|eventually|first ${LEVEL_NAME}|(?:make|making|reach|reaching|get to|getting to|finally) ${LEVEL_NAME})\\b`,
  "i",
);

// Words from the writer's instructions and data labels, or stage directions, that a note copied
// instead of following. A phrase is here only when no good note would use it.
const LEAKS = [
  "personal topic", "work subject", "another subject", "without naming", "without writing", "the title itself", "between thoughts",
  "not discussed", "not covered", "not raised", "none recorded", "nothing recorded", "wording instruction", "nothing personal",
  "said nothing about", "did not come up", "didn't come up", "no personal", "one-word sentence", "typo", "typos", "one-line judgement", "blunt verdict", "in that order", "no other matters", "nothing else came up",
  "nothing else to add", "nothing to flag", "nothing raised", "no title", "no company", "no role", "not a search", "nothing else",
  "not much else", "no other points", "additional matters", "semicolon", "numbered points", "question marks", "exclamation mark",
  "full stop", "apostrophe", "indirect speech", "work topic", "half sentences", "every sentence", "one word again", "in brackets",
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const mentions = (text: string, name: string, flags = "i") => new RegExp(`(^|[^A-Za-z])${escape(name)}($|[^A-Za-z])`, flags).test(text);

const RANGE = /\$\s?(\d{2,3}(?:\.\d+)?)\s?(?:k|K)?\s?(?:-|–|to)\s?\$?\s?(\d{2,3}(?:\.\d+)?)\s?(?:k|K)\b/g;
// Money in thousands of dollars: "$275k", "275k", "$275,000", and both ends of "$250-280k".
export function payFigures(text: string): number[] {
  const figures: number[] = [];
  for (const match of text.matchAll(RANGE)) figures.push(Number(match[1]), Number(match[2]));
  const rest = text.replace(RANGE, " ");
  for (const match of rest.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+)\b/g)) figures.push(Number(match[1]?.replace(/,/g, "")) / 1000);
  for (const match of rest.matchAll(/\$?\s?\b(\d{2,3}(?:\.\d+)?)\s?(?:k|K)\b\+?/g)) figures.push(Number(match[1]));
  return figures;
}

// Checks one note against its plan with fixed word lists, for what words show reliably however a
// fact is phrased: company names in full, years, a plain pay figure inside its band, places, and
// words copied from the writer's instructions. What a fact means is left to the blind reading.
export function scanNote(text: string, note: NoteInput, pronoun: "she" | "he", allCompanies: string[]): ScanFinding[] {
  const missing: ScanFinding[] = [];
  const added: ScanFinding[] = [];
  const miss = (kind: string, detail: string) => missing.push({ problem: "missing", kind, detail });
  const add = (kind: string, detail: string) => added.push({ problem: "added", kind, detail });

  const plannedCompanies = new Set(note.facts.flatMap((fact) => (fact.kind === "seat" || fact.kind === "candidacy" || fact.kind === "company" ? [fact.company] : [])));
  for (const company of plannedCompanies) if (!mentions(text, company)) miss("company", company);
  // A planned company's first word may start another company's name too, so planned names are
  // taken out before looking for the others.
  const rest = [...plannedCompanies].reduce((remaining, company) => remaining.replace(new RegExp(escape(company), "gi"), " "), text);
  for (const company of allCompanies) {
    if (plannedCompanies.has(company)) continue;
    if (mentions(rest, company) || mentions(rest, company.split(" ")[0] ?? company, "")) add("company", company);
  }

  const plannedYears = new Set(
    note.facts.flatMap((fact) => (fact.kind === "seat" ? [fact.startYear, fact.endYear ?? fact.startYear] : fact.kind === "candidacy" ? [fact.year] : [])).map(String),
  );
  for (const year of plannedYears) if (!text.includes(year)) miss("year", year);
  for (const year of text.match(/\b(19|20)\d\d\b/g) ?? []) if (!plannedYears.has(year)) add("year", year);

  const figures = payFigures(text);
  const pay = note.facts.find((fact) => fact.kind === "pay");
  if (pay) {
    const inBand = (k: number) => k >= pay.fromK && (pay.topK === null || k < pay.topK);
    if ((pay.say === "plain" && figures.length === 0) || !figures.every(inBand)) {
      miss("pay", `${figures.join(", ") || "no figure"} for ${pay.fromK}k to under ${pay.topK ?? "any"}k`);
    }
  } else if (figures.length > 0) {
    add("pay", figures.map((k) => `${k}k`).join(", "));
  }

  const cities = note.facts.flatMap((fact) => (fact.kind === "relocation" ? fact.cities : []));
  const allowed = new Set(cities.flatMap(cityNames));
  for (const city of cities) {
    if (!cityNames(city).some((name) => mentions(text, name.replace(/^the /, "")))) miss("relocation", city);
  }
  for (const place of [...CITIES.flatMap(cityNames), ...OTHER_PLACES]) {
    if (!allowed.has(place) && mentions(text, place.replace(/^the /, ""), "")) add("place", place);
  }

  for (const phrase of LEAKS) if (mentions(text, phrase)) add("leak", phrase);
  // The notes model now and then slips a word of another script into English text.
  const foreign = text.match(/[^\u0000-\u024F\u2000-\u206F\u2190-\u21FF\u20AC]/u);
  if (foreign) add("leak", `the character ${foreign[0]}`);

  const otherPronoun = pronoun === "she" ? /\b(he|him|his|himself)\b/i : /\b(she|her|hers|herself)\b/i;
  const wrong = text.match(otherPronoun);
  if (wrong) add("pronoun", wrong[0]);

  for (const length of text.match(/\b(?:\d+|ten|fifteen|twenty|thirty|forty|forty-five|sixty)[ -]min(?:ute)?s?\b|\b(?:half|an|one|two|whole|full|a (?:[a-z]+ )?[a-z]+)(?: an)?[ -]hour\b/gi) ?? []) {
    add("time", length);
  }

  // Wording that frames a level as one the person has not reached. Half of all people want the
  // level they hold, so the notes never say it; the blind reading catches subtler forms.
  for (const sentence of text.split(/[.;!?\n]/)) {
    if (!LEVEL_WORDS.test(sentence)) continue;
    const found = sentence.match(PROMOTION_WORDS);
    if (found) add("promotion", found[0].trim());
  }
  return [...missing, ...added];
}
