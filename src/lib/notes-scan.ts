import { CITIES } from "./facts";
import { titleVariants } from "./firm-visible";
import { cityNames, detailWords, type NoteInput } from "./notes";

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
  "named here", "one sentence on it", "inside his account", "inside her account", "names that as", "names it as", "dashes",
  "the recruiter",
];

// Wording that tells how a fact was said, ends a note on itself or the call, or puts a job-search
// status as staying in a place, which reads wrong beside a move.
const WORDING = [
  /\b(?:say|said|says|saying|stated|states|put|puts|gave|gives|told|tells|answered|admitted|mentioned|noted|named|explained|confirmed|owns)\b[^.;!?]{0,20}\bplainly\b/i,
  /\bplainly (?:said|stated|put)\b/i, /\bno hedging\b/i, /\bwithout hedging\b/i, /\bflat out\b/i, /\bwithout (?:blinking|any fuss|any waffle|(?:any )?hesitation)\b/i, /\bmentioned (?:it |that )?(?:lightly|easily)\b/i, /\bwithout (?:embellishment|ceremony)\b/i, /\bno dance\b/i, /\bput it out there\b/i,
  /\bsaid (?:it|so|that) (?:straight|flat)\b/i, /\bplain as that\b/i,
  /\bnothing (?:more|further|else) to (?:add|note)\b/i, /\bthe note ends\b/i, /\bsparse notes?\b/i, /\bno agenda\b/i, /\bfor the file\b/i, /\bjust logging\b/i,
  /\b(?:not going|(?:want|plans?|intention) to go) anywhere\b/i, /\bstay(?:ing)? put\b/i, /\bover (?:engineering|product|sales|marketing|finance|customer success)\b/i,
  /\bsettled (?:view|opinion|position)\b/i,
];
// A wanted role put as one the person is seeking or hunting for reads as an active job search,
// which only a note planned to say so may give. Hiring talk, such as "looks for people who",
// "looks for engineers for two open roles" or "what she looks for in a role", is not about the
// person's own next job.
const SEEKING =
  /\b(?:seek|seeks|seeking|search(?:es|ing) for|hunt(?:s|ing)? for|on the hunt for|look(?:s|ing)? for)\s+(?:to (?:lead|run|head)\b|(?:(?!(?:in|for|who|when|that|people|someone)\b)[\w'’-]+\s+){0,6}?(?:roles?|positions?|jobs?|posts?|seats?|openings?|opportunit(?:y|ies))\b)/gi;
const NEGATION = /\b(?:not|never|no|nor|without|cannot|(?:is|are|was|were|do|does|did|has|have|had|wo|would|ca|could|should)n['’]?t)\b/i;
// The last sentence is about the person: never the note or the recruiter's next step, and never
// the call unless the sentence is about the person too.
const ENDING = /\bone to (?:remember|watch|keep)\b|\bf\/u\b|\bfollow(?:ing)?[- ]?ups?\b|\bon the radar\b|\bkeep (?:him|her|them) (?:warm|in mind)\b|\breconnect\w*|\blogging\b|\brecord of\b|\bnotes?\b/i;
const CALL = /\b(?:call|conv|conversation|chat|catch-up)\b|\b(?:the|this|our|a|an)\s+(?:\w+\s+)?tone\b/i;
// Field labels such as "Summary:" or "Search status:" make a note read like a filled-in form.
const LABEL = /(?:^|[.;\n]\s*)(?:summary|impressions?|small talk|search(?: status)?|comp|current(?: role)?|next role|role wanted next|pay expectation)\s*[:;]/gi;
// English words that are also first names or surnames in the firm, so a lower-case one is no slip.
const NAME_WORDS = new Set(["Grace", "Ruth", "Park", "Tan"]);

export const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

const UNITS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TEENS = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const UNDER_HUNDRED = `(?:(?:${TENS.join("|")})(?:[- ](?:${UNITS.join("|")}))?|${TEENS.join("|")}|${UNITS.join("|")})`;
// "a hundred and fifty" is one amount, but in "a hundred and five hundred" the "five" starts the next.
const AMOUNT = new RegExp(
  `\\b(half a billion|(?:a|${UNITS.join("|")}) hundred(?: (?:and )?${UNDER_HUNDRED}(?![- ]hundred))?|${UNDER_HUNDRED}|\\d+(?:\\.\\d+)?)(?: (million|billion))?\\b`,
  "gi",
);
const underHundred = (words: string) => {
  const [first = "", unit = ""] = words.split(/[- ]/);
  if (TENS.includes(first)) return (TENS.indexOf(first) + 2) * 10 + UNITS.indexOf(unit) + 1;
  return TEENS.includes(first) ? TEENS.indexOf(first) + 10 : UNITS.indexOf(first) + 1;
};
// Amounts of money in millions written in words or digits, such as "between ten and fifty million"
// or "half a billion". A bare number joined to the next amount by "and" or "to" takes its scale.
function millions(text: string): { millions: number; words: string }[] {
  const amounts = [...text.matchAll(AMOUNT)].map((match) => {
    const words = (match[1] ?? "").toLowerCase();
    const hundred = words.match(/^(\w+) hundred(?: (?:and )?(.+))?$/);
    const value =
      words === "half a billion"
        ? 500
        : hundred
          ? (hundred[1] === "a" ? 1 : UNITS.indexOf(hundred[1] ?? "") + 1) * 100 + (hundred[2] ? underHundred(hundred[2]) : 0)
          : /^\d/.test(words)
            ? Number(words)
            : underHundred(words);
    const scale = words === "half a billion" ? 1 : match[2] === undefined ? null : match[2].toLowerCase() === "billion" ? 1000 : 1;
    return { value, scale, words: match[0], start: match.index, end: match.index + match[0].length };
  });
  for (let i = amounts.length - 2; i >= 0; i--) {
    const [amount, next] = [amounts[i], amounts[i + 1]];
    if (amount && next && amount.scale === null && /^\s*(?:and|to|or|-|–)\s*\$?$/i.test(text.slice(amount.end, next.start))) amount.scale = next.scale;
  }
  return amounts.flatMap((amount) => (amount.scale === null ? [] : [{ millions: amount.value * amount.scale, words: amount.words }]));
}

// Checks one note against its plan with fixed word lists, for what words show reliably however a
// fact is phrased: company names in full, years, a plain pay figure inside its band, places, and
// words copied from the writer's instructions. What a fact means is left to the blind reading.
export function scanNote(text: string, note: NoteInput, person: { name: string; pronoun: "she" | "he" }, allCompanies: string[]): ScanFinding[] {
  const missing: ScanFinding[] = [];
  const added: ScanFinding[] = [];
  const miss = (kind: string, detail: string) => missing.push({ problem: "missing", kind, detail });
  const add = (kind: string, detail: string) => added.push({ problem: "added", kind, detail });

  const plannedCompanies = new Set(note.facts.flatMap((fact) => (fact.kind === "seat" || fact.kind === "candidacy" || fact.kind === "company" ? [fact.company] : [])));
  for (const company of plannedCompanies) if (!mentions(text, company)) miss("company", company);
  // A planned company's first word may start another company's name too, so planned names are
  // taken out before looking for the others. A city's other name may hold a company's first word
  // ("Haight-Ashbury"), so places are also taken out before looking for a first word alone; the
  // places themselves are checked below.
  const unplanned = [...plannedCompanies].reduce((remaining, company) => remaining.replace(new RegExp(escape(company), "gi"), " "), text);
  const rest = CITIES.flatMap(cityNames).reduce(
    (remaining, place) => remaining.replace(new RegExp(`(?<![A-Za-z])${escape(place)}(?![A-Za-z])`, "g"), " "),
    unplanned,
  );
  // Either test needs the company's first word as a whole word, so the words present are looked up
  // first: a firm-wide scan reads 60,000 notes against 3,000 companies.
  const present = new Set(unplanned.toLowerCase().split(/[^a-z]+/));
  for (const company of allCompanies) {
    const first = company.split(" ")[0] ?? company;
    if (plannedCompanies.has(company) || (/^[A-Za-z]+$/.test(first) && !present.has(first.toLowerCase()))) continue;
    if (mentions(unplanned, company) || mentions(rest, first, "")) add("company", company);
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

  for (const pattern of WORDING) {
    const found = text.match(pattern);
    if (found) add("wording", found[0]);
  }
  if (!note.facts.some((fact) => fact.kind === "availability" && fact.availability === "actively looking")) {
    for (const match of text.matchAll(SEEKING)) {
      const before = text.slice(0, match.index).split(/[,.;:!?\n—–]|\b(?:though|but)\b/).at(-1) ?? "";
      const after = text.slice(match.index + match[0].length).split(/[,.;:!?\n—–]/)[0] ?? "";
      if (!NEGATION.test(`${before} ${after}`)) add("seeking", match[0]);
    }
  }
  const first = person.name.split(" ")[0] ?? person.name;
  // A run-on note is one long sentence, so only the end of the last one is looked at.
  const last = text.trim().split(/(?<=[.!?])\s+|\n+/).at(-1) ?? "";
  const ending = last.split(/\s+/).slice(-12).join(" ");
  const aboutPerson = new RegExp(`\\b(?:he|she|him|her|his|hers|they|them|their|${escape(first)})\\b`, "i").test(last);
  const endsOn = ending.match(ENDING) ?? (aboutPerson ? null : ending.match(CALL));
  if (endsOn) add("ending", endsOn[0]);
  if ([...text.matchAll(LABEL)].length >= 2) add("leak", "labelled fields");
  // The recruiter writes in the first person, never about themselves by name.
  const recruiter = note.recruiter.name.split(" ")[0] ?? "";
  if (recruiter !== "" && recruiter !== first && mentions(text, recruiter, "")) add("leak", `the recruiter's name ${recruiter}`);

  // Names of people and companies, and titles, keep their capitals even in a lower-case voice.
  const titles = note.facts.flatMap((fact) => (fact.kind === "seat" || fact.kind === "candidacy" || fact.kind === "next seat" ? titleVariants(fact.function, fact.level) : []));
  const nameParts = [person.name, ...person.name.split(" ").filter((part) => !NAME_WORDS.has(part))];
  for (const proper of [...nameParts, ...plannedCompanies, ...titles]) {
    for (const match of text.matchAll(new RegExp(`(?<![A-Za-z])${escape(proper)}(?![A-Za-z])`, "gi"))) {
      const written = match[0];
      const right = proper === written || (titles.includes(proper) && titles.includes(written));
      if (!right && !(nameParts.includes(proper) && written[0] === proper[0])) add("case", written);
    }
  }

  // A company detail said plainly is written in words that may also be the plain words of one said
  // another way, as for two venture-backed companies, or a listed company's stage and ownership.
  // Each detail said plainly owns the first place its words appear that no other one owns, in a
  // sentence that names its company and no other company with a detail said another way.
  const sentenceEnds = [...text.matchAll(/[.;!?](?=\s|$)|\n/g)].map((match) => match.index);
  const sentenceAt = (at: number) => text.slice((sentenceEnds.findLast((end) => end < at) ?? -1) + 1, sentenceEnds.find((end) => end >= at) ?? text.length);
  const indirectCompanies = note.facts.flatMap((fact) => (fact.kind === "company" && fact.say === "indirect" ? [fact.company] : []));
  const plainAt = new Set<number>();
  for (const fact of note.facts) {
    if (fact.kind !== "company" || fact.say !== "plain") continue;
    const ownSentence = (at: number) => {
      const sentence = sentenceAt(at);
      return mentions(sentence, fact.company) && !indirectCompanies.some((company) => company !== fact.company && mentions(sentence, company));
    };
    const starts = detailWords(fact)
      .flatMap((words) => [...text.matchAll(new RegExp(escape(words), "gi"))].map((match) => match.index))
      .filter(ownSentence);
    const first = starts.filter((start) => !plainAt.has(start)).sort((a, b) => a - b)[0];
    if (first !== undefined) plainAt.add(first);
  }
  for (const fact of note.facts) {
    if (fact.say !== "indirect") continue;
    const plainWords =
      fact.kind === "availability"
          ? /\b(?:settled|looking|actively|open)\b/i
          : fact.kind === "relocation"
            ? /\brelocat/i
            : fact.kind === "candidacy" && fact.reason === null
              ? /\bplaced\b/i
              : fact.kind === "company" && fact.attribute === "revenue"
                ? /\$\s?\d+(?:\.\d+)?\s?(?:-\s?\$?\d+\s?)?[MB]\b/
                : fact.kind === "company" && fact.attribute === "stage"
                  ? /\bSeries [A-D]\b|\bpublicly (?:listed|traded)\b/i
                  : fact.kind === "company"
                    ? /\b(?:venture|VC|PE|private[- ]equity)[- ]backed\b|\bpublicly (?:listed|traded)\b|\bbootstrapped\b/i
                    : null;
    const found = plainWords && [...text.matchAll(new RegExp(plainWords.source, `${plainWords.flags}g`))].find((match) => !plainAt.has(match.index));
    if (found) add("plain words", found[0]);
    // Revenue put another way gives its band's ends in words, never a narrower range or another figure.
    if (fact.kind === "company" && fact.attribute === "revenue") {
      const ends = (fact.value.match(/\d+/g) ?? []).map(Number);
      const wrong = millions(text).filter((amount) => !ends.includes(amount.millions));
      if (wrong.length > 0) miss("revenue", wrong.map((amount) => amount.words).join(", "));
    }
    // Pay put another way has no "$", "k" or "thousand".
    if (fact.kind === "pay" && figures.length > 0) add("plain words", figures.map((k) => `${k}k`).join(", "));
  }

  // A move may point at a city through a sister, daughter or brother who lives there, so after
  // that relative in the same sentence "near her" or "near him" is about them.
  const otherPronoun = person.pronoun === "she" ? /\b(he|him|his|himself)\b/gi : /\b(she|her|hers|herself)\b/gi;
  const relative = person.pronoun === "she" ? { word: /\bbrother\b/i, pronoun: "him" } : { word: /\b(?:sister|daughter)\b/i, pronoun: "her" };
  const moves = note.facts.some((fact) => fact.kind === "relocation");
  const wrong = text
    .split(/[.;!?\n]/)
    .flatMap((sentence) => [...sentence.matchAll(otherPronoun)].map((match) => ({ sentence, match })))
    .find(({ sentence, match }) => {
      const before = sentence.slice(0, match.index);
      return !(moves && match[0].toLowerCase() === relative.pronoun && /\bnear\s+$/i.test(before) && relative.word.test(before));
    });
  if (wrong) add("pronoun", wrong.match[0]);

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
