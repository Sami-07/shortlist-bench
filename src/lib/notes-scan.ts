import { CITIES } from "./facts";
import { titleVariants } from "./firm-visible";
import { cityNames, detailWords, type FactDetail, type NoteInput } from "./notes";

// A fact a note states that its plan does not give ("added"), or a planned fact it does not state
// in the words this scan can see ("missing").
export type ScanFinding = { problem: "added" | "missing"; kind: string; detail: string };

type Person = { name: string; pronoun: "she" | "he" };
type Findings = { miss: (kind: string, detail: string) => void; add: (kind: string, detail: string) => void };

// Checks one note against its plan with fixed word lists, for what words show reliably however a
// fact is phrased: company names in full, years, a plain pay figure inside its band, places, and
// words copied from the writer's instructions. What a fact means is left to the blind reading.
// Missing facts come first, then added ones, each in the order of the rules below.
export function scanNote(text: string, note: NoteInput, person: Person, allCompanies: string[]): ScanFinding[] {
  const missing: ScanFinding[] = [];
  const added: ScanFinding[] = [];
  const found: Findings = {
    miss: (kind, detail) => missing.push({ problem: "missing", kind, detail }),
    add: (kind, detail) => added.push({ problem: "added", kind, detail }),
  };

  checkCompanies(text, note, allCompanies, found);
  checkYears(text, note, found);
  const figures = checkPay(text, note, found);
  checkPlaces(text, note, found);
  checkCopiedInstructions(text, found);
  checkWording(text, found);
  checkSeeking(text, note, found);
  checkEnding(text, person, found);
  checkLabelsAndRecruiterName(text, note, person, found);
  checkCapitals(text, note, person, found);
  checkPlainWords(text, note, figures, found);
  checkPronoun(text, note, person, found);
  checkTimeLength(text, found);
  checkPromotion(text, found);
  return [...missing, ...added];
}

export const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const mentions = (text: string, name: string, flags = "i") =>
  new RegExp(`(^|[^A-Za-z])${escape(name)}($|[^A-Za-z])`, flags).test(text);

const plannedCompaniesOf = (note: NoteInput) =>
  new Set(
    note.facts.flatMap((fact) => (fact.kind === "seat" || fact.kind === "candidacy" || fact.kind === "company" ? [fact.company] : [])),
  );

// Each planned company is named in full; no other company is named, in full or by its first word.
function checkCompanies(text: string, note: NoteInput, allCompanies: string[], found: Findings) {
  const plannedCompanies = plannedCompaniesOf(note);
  for (const company of plannedCompanies) if (!mentions(text, company)) found.miss("company", company);
  // A planned company's first word may start another company's name too, so planned names are
  // taken out before looking for the others. A city's other name may hold a company's first word
  // ("Haight-Ashbury"), so places are also taken out before looking for a first word alone; the
  // places themselves are checked in checkPlaces.
  let unplanned = text;
  for (const company of plannedCompanies) unplanned = unplanned.replace(new RegExp(escape(company), "gi"), " ");
  let rest = unplanned;
  for (const place of CITIES.flatMap(cityNames)) {
    rest = rest.replace(new RegExp(`(?<![A-Za-z])${escape(place)}(?![A-Za-z])`, "g"), " ");
  }
  // Either test needs the company's first word as a whole word, so the words present are looked up
  // first: a firm-wide scan reads 60,000 notes against 3,000 companies.
  const present = new Set(unplanned.toLowerCase().split(/[^a-z]+/));
  for (const company of allCompanies) {
    const first = company.split(" ")[0] ?? company;
    if (plannedCompanies.has(company)) continue;
    if (/^[A-Za-z]+$/.test(first) && !present.has(first.toLowerCase())) continue;
    if (mentions(unplanned, company) || mentions(rest, first, "")) found.add("company", company);
  }
}

// Every planned year appears, and no other year does.
function checkYears(text: string, note: NoteInput, found: Findings) {
  const plannedYears = new Set<string>();
  for (const fact of note.facts) {
    if (fact.kind === "seat") plannedYears.add(String(fact.startYear)).add(String(fact.endYear ?? fact.startYear));
    if (fact.kind === "candidacy") plannedYears.add(String(fact.year));
  }
  for (const year of plannedYears) if (!text.includes(year)) found.miss("year", year);
  for (const year of text.match(/\b(19|20)\d\d\b/g) ?? []) if (!plannedYears.has(year)) found.add("year", year);
}

// A planned pay figure said plainly appears, and every figure is inside the band; a note with no
// planned pay gives no figure. Returns the figures, for checkPlainWords.
function checkPay(text: string, note: NoteInput, found: Findings): number[] {
  const figures = payFigures(text);
  const pay = note.facts.find((fact) => fact.kind === "pay");
  if (pay) {
    const inBand = (k: number) => k >= pay.fromK && (pay.topK === null || k < pay.topK);
    if ((pay.say === "plain" && figures.length === 0) || !figures.every(inBand)) {
      found.miss("pay", `${figures.join(", ") || "no figure"} for ${pay.fromK}k to under ${pay.topK ?? "any"}k`);
    }
  } else if (figures.length > 0) {
    found.add("pay", figures.map((k) => `${k}k`).join(", "));
  }
  return figures;
}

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

// Places outside the firm's cities, or regions that point at several of them.
const OTHER_PLACES = [
  "Europe", "Asia", "America", "the States", "the US", "USA", "California", "East Coast", "West Coast", "Dubai",
  "Sydney", "Tokyo", "Mumbai", "Bangalore", "Hong Kong", "Zurich", "Madrid", "Lisbon", "Stockholm", "Copenhagen", "Munich",
  "Barcelona", "Milan", "Vancouver", "Montreal", "Miami", "Portland", "Scotland", "Spain", "Italy", "Portugal", "India", "Japan",
  "Australia", "Mexico", "Brazil", "Florida", "New Jersey", "Santa Monica", "Silver Lake", "Marina Bay", "Tiong Bahru", "Bay Area",
];

// Each planned relocation city is named by one of its names, and no other place is named.
function checkPlaces(text: string, note: NoteInput, found: Findings) {
  const cities = note.facts.flatMap((fact) => (fact.kind === "relocation" ? fact.cities : []));
  const allowed = new Set(cities.flatMap(cityNames));
  for (const city of cities) {
    if (!cityNames(city).some((name) => mentions(text, name.replace(/^the /, "")))) found.miss("relocation", city);
  }
  for (const place of [...CITIES.flatMap(cityNames), ...OTHER_PLACES]) {
    if (!allowed.has(place) && mentions(text, place.replace(/^the /, ""), "")) found.add("place", place);
  }
}

// Words from the writer's instructions and data labels, or stage directions, that a note copied
// instead of following. A phrase is here only when no good note would use it.
const LEAKS = [
  "personal topic", "work subject", "another subject", "without naming", "without writing", "the title itself", "between thoughts",
  "not discussed", "not covered", "not raised", "none recorded", "nothing recorded", "wording instruction", "nothing personal",
  "said nothing about", "did not come up", "didn't come up", "no personal", "one-word sentence", "typo", "typos", "one-line judgement",
  "blunt verdict", "in that order", "no other matters", "nothing else came up",
  "nothing else to add", "nothing to flag", "nothing raised", "no title", "no company", "no role", "not a search", "nothing else",
  "not much else", "no other points", "additional matters", "semicolon", "numbered points", "question marks", "exclamation mark",
  "full stop", "apostrophe", "indirect speech", "work topic", "half sentences", "every sentence", "one word again", "in brackets",
  "named here", "one sentence on it", "inside his account", "inside her account", "names that as", "names it as", "dashes",
  "the recruiter",
];

function checkCopiedInstructions(text: string, found: Findings) {
  for (const phrase of LEAKS) if (mentions(text, phrase)) found.add("leak", phrase);
  // The notes model now and then slips a word of another script into English text.
  const foreign = text.match(/[^\u0000-ɏ -⁯←-⇿€]/u);
  if (foreign) found.add("leak", `the character ${foreign[0]}`);
}

// Wording that tells how a fact was said, ends a note on itself or the call, or puts a job-search
// status as staying in a place, which reads wrong beside a move.
const WORDING = [
  /\b(?:say|said|says|saying|stated|states|put|puts|gave|gives|told|tells|answered|admitted|mentioned|noted|named|explained|confirmed|owns)\b[^.;!?]{0,20}\bplainly\b/i,
  /\bplainly (?:said|stated|put)\b/i,
  /\bno hedging\b/i,
  /\bwithout hedging\b/i,
  /\bflat out\b/i,
  /\bwithout (?:blinking|any fuss|any waffle|(?:any )?hesitation)\b/i,
  /\bmentioned (?:it |that )?(?:lightly|easily)\b/i,
  /\bwithout (?:embellishment|ceremony)\b/i,
  /\bno dance\b/i,
  /\bput it out there\b/i,
  /\bsaid (?:it|so|that) (?:straight|flat)\b/i,
  /\bplain as that\b/i,
  /\bnothing (?:more|further|else) to (?:add|note)\b/i,
  /\bthe note ends\b/i,
  /\bsparse notes?\b/i,
  /\bno agenda\b/i,
  /\bfor the file\b/i,
  /\bjust logging\b/i,
  /\b(?:not going|(?:want|plans?|intention) to go) anywhere\b/i,
  /\bstay(?:ing)? put\b/i,
  /\bover (?:engineering|product|sales|marketing|finance|customer success)\b/i,
  /\bsettled (?:view|opinion|position)\b/i,
];

function checkWording(text: string, found: Findings) {
  for (const pattern of WORDING) {
    const match = text.match(pattern);
    if (match) found.add("wording", match[0]);
  }
}

// A wanted role put as one the person is seeking or hunting for reads as an active job search,
// which only a note planned to say so may give. Hiring talk, such as "looks for people who",
// "looks for engineers for two open roles" or "what she looks for in a role", is not about the
// person's own next job.
const SEEKING =
  /\b(?:seek|seeks|seeking|search(?:es|ing) for|hunt(?:s|ing)? for|on the hunt for|look(?:s|ing)? for)\s+(?:to (?:lead|run|head)\b|(?:(?!(?:in|for|who|when|that|people|someone)\b)[\w'’-]+\s+){0,6}?(?:roles?|positions?|jobs?|posts?|seats?|openings?|opportunit(?:y|ies))\b)/gi;
const NEGATION = /\b(?:not|never|no|nor|without|cannot|(?:is|are|was|were|do|does|did|has|have|had|wo|would|ca|could|should)n['’]?t)\b/i;

// A search phrase counts unless its own clause negates it, as in "is not looking for a new role".
function checkSeeking(text: string, note: NoteInput, found: Findings) {
  if (note.facts.some((fact) => fact.kind === "availability" && fact.availability === "actively looking")) return;
  for (const match of text.matchAll(SEEKING)) {
    const before = text.slice(0, match.index).split(/[,.;:!?\n—–]|\b(?:though|but)\b/).at(-1) ?? "";
    const after = text.slice(match.index + match[0].length).split(/[,.;:!?\n—–]/)[0] ?? "";
    if (!NEGATION.test(`${before} ${after}`)) found.add("seeking", match[0]);
  }
}

// The last sentence is about the person: never the note or the recruiter's next step, and never
// the call unless the sentence is about the person too.
const ENDING =
  /\bone to (?:remember|watch|keep)\b|\bf\/u\b|\bfollow(?:ing)?[- ]?ups?\b|\bon the radar\b|\bkeep (?:him|her|them) (?:warm|in mind)\b|\breconnect\w*|\blogging\b|\brecord of\b|\bnotes?\b/i;
const CALL = /\b(?:call|conv|conversation|chat|catch-up)\b|\b(?:the|this|our|a|an)\s+(?:\w+\s+)?tone\b/i;

function checkEnding(text: string, person: Person, found: Findings) {
  const first = person.name.split(" ")[0] ?? person.name;
  // A run-on note is one long sentence, so only the end of the last one is looked at.
  const last = text.trim().split(/(?<=[.!?])\s+|\n+/).at(-1) ?? "";
  const ending = last.split(/\s+/).slice(-12).join(" ");
  const aboutPerson = new RegExp(`\\b(?:he|she|him|her|his|hers|they|them|their|${escape(first)})\\b`, "i").test(last);
  const endsOn = ending.match(ENDING) ?? (aboutPerson ? null : ending.match(CALL));
  if (endsOn) found.add("ending", endsOn[0]);
}

// Field labels such as "Summary:" or "Search status:" make a note read like a filled-in form.
const LABEL = /(?:^|[.;\n]\s*)(?:summary|impressions?|small talk|search(?: status)?|comp|current(?: role)?|next role|role wanted next|pay expectation)\s*[:;]/gi;

function checkLabelsAndRecruiterName(text: string, note: NoteInput, person: Person, found: Findings) {
  if ([...text.matchAll(LABEL)].length >= 2) found.add("leak", "labelled fields");
  // The recruiter writes in the first person, never about themselves by name.
  const first = person.name.split(" ")[0] ?? person.name;
  const recruiter = note.recruiter.name.split(" ")[0] ?? "";
  if (recruiter !== "" && recruiter !== first && mentions(text, recruiter, "")) found.add("leak", `the recruiter's name ${recruiter}`);
}

// English words that are also first names or surnames in the firm, so a lower-case one is no slip.
const NAME_WORDS = new Set(["Grace", "Ruth", "Park", "Tan"]);

// Names of people and companies, and titles, keep their capitals even in a lower-case voice. A
// title may be written as any of its variants, and a name only needs its first letter right.
function checkCapitals(text: string, note: NoteInput, person: Person, found: Findings) {
  const titles = note.facts.flatMap((fact) =>
    fact.kind === "seat" || fact.kind === "candidacy" || fact.kind === "next seat" ? titleVariants(fact.function, fact.level) : [],
  );
  const nameParts = [person.name, ...person.name.split(" ").filter((part) => !NAME_WORDS.has(part))];
  for (const proper of [...nameParts, ...plannedCompaniesOf(note), ...titles]) {
    for (const match of text.matchAll(new RegExp(`(?<![A-Za-z])${escape(proper)}(?![A-Za-z])`, "gi"))) {
      const written = match[0];
      const right = proper === written || (titles.includes(proper) && titles.includes(written));
      if (!right && !(nameParts.includes(proper) && written[0] === proper[0])) found.add("case", written);
    }
  }
}

// The plain words of a fact the plan puts another way, which the note must not also use, or null
// when this scan cannot see them.
function plainWordsOf(fact: FactDetail): RegExp | null {
  if (fact.kind === "availability") return /\b(?:settled|looking|actively|open)\b/i;
  if (fact.kind === "relocation") return /\brelocat/i;
  if (fact.kind === "candidacy" && fact.reason === null) return /\bplaced\b/i;
  if (fact.kind !== "company") return null;
  if (fact.attribute === "revenue") return /\$\s?\d+(?:\.\d+)?\s?(?:-\s?\$?\d+\s?)?[MB]\b/;
  if (fact.attribute === "stage") return /\bSeries [A-D]\b|\bpublicly (?:listed|traded)\b/i;
  return /\b(?:venture|VC|PE|private[- ]equity)[- ]backed\b|\bpublicly (?:listed|traded)\b|\bbootstrapped\b/i;
}

// A fact put another way is said only that way: no plain words for it beside the other ones.
function checkPlainWords(text: string, note: NoteInput, figures: number[], found: Findings) {
  const plainAt = plainDetailPlaces(text, note);
  for (const fact of note.facts) {
    if (fact.say !== "indirect") continue;
    const plainWords = plainWordsOf(fact);
    if (plainWords) {
      const all = text.matchAll(new RegExp(plainWords.source, `${plainWords.flags}g`));
      const match = [...all].find((entry) => !plainAt.has(entry.index));
      if (match) found.add("plain words", match[0]);
    }
    // Revenue put another way gives its band's ends in words, never a narrower range or another figure.
    if (fact.kind === "company" && fact.attribute === "revenue") {
      const ends = (fact.value.match(/\d+/g) ?? []).map(Number);
      const wrong = millions(text).filter((amount) => !ends.includes(amount.millions));
      if (wrong.length > 0) found.miss("revenue", wrong.map((amount) => amount.words).join(", "));
    }
    // Pay put another way has no "$", "k" or "thousand".
    if (fact.kind === "pay" && figures.length > 0) found.add("plain words", figures.map((k) => `${k}k`).join(", "));
  }
}

// Where in the text company details said plainly use their own words, so checkPlainWords does not
// take them for the plain words of a detail put another way: two venture-backed companies, or a
// listed company's stage and ownership, share words. Each detail said plainly owns the first
// place its words appear that no other one owns, in a sentence that names its company and no
// other company with a detail said another way.
function plainDetailPlaces(text: string, note: NoteInput): Set<number> {
  const sentenceEnds = [...text.matchAll(/[.;!?](?=\s|$)|\n/g)].map((match) => match.index);
  const sentenceAt = (at: number) => {
    const start = (sentenceEnds.findLast((end) => end < at) ?? -1) + 1;
    return text.slice(start, sentenceEnds.find((end) => end >= at) ?? text.length);
  };
  const indirectCompanies = note.facts.flatMap((fact) => (fact.kind === "company" && fact.say === "indirect" ? [fact.company] : []));
  const plainAt = new Set<number>();
  for (const fact of note.facts) {
    if (fact.kind !== "company" || fact.say !== "plain") continue;
    const ownSentence = (at: number) => {
      const sentence = sentenceAt(at);
      const namesAnother = indirectCompanies.some((company) => company !== fact.company && mentions(sentence, company));
      return mentions(sentence, fact.company) && !namesAnother;
    };
    const starts = detailWords(fact)
      .flatMap((words) => [...text.matchAll(new RegExp(escape(words), "gi"))].map((match) => match.index))
      .filter(ownSentence);
    const first = starts.filter((start) => !plainAt.has(start)).sort((a, b) => a - b)[0];
    if (first !== undefined) plainAt.add(first);
  }
  return plainAt;
}

const UNITS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TEENS = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const UNDER_HUNDRED = `(?:(?:${TENS.join("|")})(?:[- ](?:${UNITS.join("|")}))?|${TEENS.join("|")}|${UNITS.join("|")})`;
// "a hundred and fifty" is one amount, but in "a hundred and five hundred" the "five" starts the next.
const AMOUNT = new RegExp(
  `\\b(half a billion|(?:a|${UNITS.join("|")}) hundred(?: (?:and )?${UNDER_HUNDRED}(?![- ]hundred))?|${UNDER_HUNDRED}|\\d+(?:\\.\\d+)?)(?: (million|billion))?\\b`,
  "gi",
);

// Amounts of money in millions written in words or digits, such as "between ten and fifty million"
// or "half a billion". A bare number joined to the next amount by "and" or "to" takes its scale.
function millions(text: string): { millions: number; words: string }[] {
  const amounts = [...text.matchAll(AMOUNT)].map((match) => {
    const words = (match[1] ?? "").toLowerCase();
    // Null until a scale is known: "ten" alone may be ten of anything.
    let scale: number | null = null;
    if (words === "half a billion") scale = 1;
    else if (match[2] !== undefined) scale = match[2].toLowerCase() === "billion" ? 1000 : 1;
    return { value: amountValue(words), scale, words: match[0], start: match.index, end: match.index + match[0].length };
  });
  for (let i = amounts.length - 2; i >= 0; i--) {
    const [amount, next] = [amounts[i], amounts[i + 1]];
    if (amount && next && amount.scale === null && /^\s*(?:and|to|or|-|–)\s*\$?$/i.test(text.slice(amount.end, next.start))) {
      amount.scale = next.scale;
    }
  }
  return amounts.flatMap((amount) => (amount.scale === null ? [] : [{ millions: amount.value * amount.scale, words: amount.words }]));
}

// The number an amount's words name: "half a billion" is 500 (millions), "a hundred and fifty"
// 150, "forty-five" 45.
function amountValue(words: string): number {
  if (words === "half a billion") return 500;
  const hundred = words.match(/^(\w+) hundred(?: (?:and )?(.+))?$/);
  if (hundred) {
    const hundreds = hundred[1] === "a" ? 1 : UNITS.indexOf(hundred[1] ?? "") + 1;
    const rest = hundred[2] ? underHundred(hundred[2]) : 0;
    return hundreds * 100 + rest;
  }
  if (/^\d/.test(words)) return Number(words);
  return underHundred(words);
}

function underHundred(words: string): number {
  const [first = "", unit = ""] = words.split(/[- ]/);
  if (TENS.includes(first)) return (TENS.indexOf(first) + 2) * 10 + UNITS.indexOf(unit) + 1;
  return TEENS.includes(first) ? TEENS.indexOf(first) + 10 : UNITS.indexOf(first) + 1;
}

// The other gender's pronoun is a slip, found once per note. A move may point at a city through a
// sister, daughter or brother who lives there, so after that relative in the same sentence "near
// her" or "near him" is about them.
function checkPronoun(text: string, note: NoteInput, person: Person, found: Findings) {
  const otherPronoun = person.pronoun === "she" ? /\b(he|him|his|himself)\b/gi : /\b(she|her|hers|herself)\b/gi;
  const relative =
    person.pronoun === "she" ? { word: /\bbrother\b/i, pronoun: "him" } : { word: /\b(?:sister|daughter)\b/i, pronoun: "her" };
  const moves = note.facts.some((fact) => fact.kind === "relocation");
  for (const sentence of text.split(/[.;!?\n]/)) {
    for (const match of sentence.matchAll(otherPronoun)) {
      const before = sentence.slice(0, match.index);
      const nearRelative = moves && match[0].toLowerCase() === relative.pronoun && /\bnear\s+$/i.test(before) && relative.word.test(before);
      if (nearRelative) continue;
      found.add("pronoun", match[0]);
      return;
    }
  }
}

// How long the call or anything else lasted is a length of time, which no note may give.
const TIME_LENGTH =
  /\b(?:\d+|ten|fifteen|twenty|thirty|forty|forty-five|sixty)[ -]min(?:ute)?s?\b|\b(?:half|an|one|two|whole|full|a (?:[a-z]+ )?[a-z]+)(?: an)?[ -]hour\b/gi;

function checkTimeLength(text: string, found: Findings) {
  for (const length of text.match(TIME_LENGTH) ?? []) found.add("time", length);
}

const LEVEL_WORDS = /\b(director|vice president|vp|svp|chief|c-level|c-suite|head of|cxo|cto|cpo|cro|cmo|cfo|cco)\b/i;
const LEVEL_NAME = "(?:the |a |an )?(?:director|senior|vp|vice|svp|chief|c-level|c-suite|head)";
const PROMOTION_WORDS = new RegExp(
  `\\b(?:promot(?:ed|ion)|step(?:ping)? up|next step (?:is |would be |being )?(?:to|into|up)|mov(?:e|ing) up|one day|some ?day|eventually|first ${LEVEL_NAME}|(?:make|making|reach|reaching|get to|getting to|finally) ${LEVEL_NAME})\\b`,
  "i",
);

// Wording that frames a level as one the person has not reached. Half of all people want the
// level they hold, so the notes never say it; the blind reading catches subtler forms.
function checkPromotion(text: string, found: Findings) {
  for (const sentence of text.split(/[.;!?\n]/)) {
    if (!LEVEL_WORDS.test(sentence)) continue;
    const match = sentence.match(PROMOTION_WORDS);
    if (match) found.add("promotion", match[0].trim());
  }
}
