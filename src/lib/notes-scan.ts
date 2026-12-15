import { CITIES } from "./facts";
import { CITY_POINTERS, type NoteInput } from "./notes";

// A fact a note states that its plan does not give ("added"), or a planned fact it does not state
// in the words this scan can see ("missing").
export type ScanFinding = { problem: "added" | "missing"; kind: string; detail: string };

// Places outside the firm's cities, or regions that point at several of them.
const OTHER_PLACES = [
  "Europe", "Asia", "America", "the States", "the US", "USA", "California", "East Coast", "West Coast", "Dubai",
  "Sydney", "Tokyo", "Mumbai", "Bangalore", "Hong Kong", "Zurich", "Madrid", "Lisbon", "Stockholm", "Copenhagen", "Munich",
  "Barcelona", "Milan", "Vancouver", "Montreal", "Miami", "Portland", "Scotland", "Spain", "Italy", "Portugal", "India", "Japan",
  "Australia", "Mexico", "Brazil", "Florida", "New Jersey",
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
// fact is phrased: company names in full, years, a plain pay figure inside its band, and places.
// What a fact means is left to the blind reading.
export function scanNote(text: string, note: NoteInput, allCompanies: string[]): ScanFinding[] {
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
  const allowed = new Set(cities.flatMap((city) => [city, ...CITY_POINTERS[city]]));
  for (const city of cities) {
    if (![city, ...CITY_POINTERS[city]].some((name) => mentions(text, name.replace(/^the /, "")))) miss("relocation", city);
  }
  for (const place of [...CITIES, ...CITIES.flatMap((city) => CITY_POINTERS[city]), ...OTHER_PLACES]) {
    if (!allowed.has(place) && mentions(text, place.replace(/^the /, ""), "")) add("place", place);
  }
  return [...missing, ...added];
}
