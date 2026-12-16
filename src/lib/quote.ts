// Finding a model's quote in a person's visible record. The criteria check uses it to confirm a
// quote, and the site to mark the same quote in the same text, so it imports nothing.

// Where a quote was found: the part's id, and where in the part's own text it starts and ends
// (end exclusive), so text.slice(start, end) is the quote as the record writes it.
export type QuoteMatch = { partId: string; start: number; end: number };

// Finds the quote in one of the parts, trying the part the model cited first. Only harmless
// differences are allowed: runs of spacing, curly against straight quotation marks, and quotation
// marks around the whole quote. Anything else, such as a changed or left-out word, or a quote
// that cuts a word, is no match.
export function matchQuote(quote: string, parts: { id: string; text: string }[], cited: string): QuoteMatch | null {
  const wanted = normalise(quote)
    .text.trim()
    .replace(/^"(.*)"$/, "$1")
    .replace(/^'(.*)'$/, "$1")
    .trim();
  if (wanted === "") return null;
  for (const part of [...parts.filter((part) => part.id === cited), ...parts.filter((part) => part.id !== cited)]) {
    const { text, at } = normalise(part.text);
    for (let found = text.indexOf(wanted); found >= 0; found = text.indexOf(wanted, found + 1)) {
      const start = at[found];
      const last = at[found + wanted.length - 1];
      if (start !== undefined && last !== undefined && onWordBoundaries(text, found, found + wanted.length)) return { partId: part.id, start, end: last + 1 };
    }
  }
  return null;
}

// A quote that starts or ends with a letter or digit must start or end a word in the record, so
// "VP Sales" is not found inside "SVP Sales": that would be false evidence for a wrong level.
function onWordBoundaries(text: string, from: number, to: number): boolean {
  const wordy = (char: string) => /[\p{L}\p{N}]/u.test(char);
  const startsClean = !wordy(text.charAt(from)) || !wordy(text.charAt(from - 1));
  const endsClean = !wordy(text.charAt(to - 1)) || !wordy(text.charAt(to));
  return startsClean && endsClean;
}

// The text with every run of spacing as one space and every quotation mark straight, and for each
// character of it, where it came from in the original.
function normalise(original: string): { text: string; at: number[] } {
  let text = "";
  const at: number[] = [];
  // By UTF-16 unit, as slice counts.
  for (let i = 0; i < original.length; i++) {
    const char = original.charAt(i);
    if (/\s/.test(char)) {
      if (text === "" || text.endsWith(" ")) continue;
      text += " ";
    } else if ("‘’‚‛".includes(char)) text += "'";
    else if ("“”„‟".includes(char)) text += '"';
    else text += char;
    at.push(i);
  }
  return { text, at };
}
