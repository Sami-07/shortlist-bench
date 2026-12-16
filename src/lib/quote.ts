// Finding a model's quote in a person's visible record. The criteria check uses it to confirm a
// quote, and the site to mark the same quote in the same text, so it imports nothing.

// Where a quote was found: the part's id, and where in the part's own text it starts and ends
// (end exclusive), so text.slice(start, end) is the quote as the record writes it.
export type QuoteMatch = { partId: string; start: number; end: number };

// Finds the quote in one of the parts, trying the part the model cited first. Only harmless
// differences are allowed: runs of spacing, curly against straight quotation marks, and quotation
// marks around the whole quote. Anything else, such as a changed or left-out word, is no match.
export function matchQuote(quote: string, parts: { id: string; text: string }[], cited: string): QuoteMatch | null {
  const wanted = normalise(quote)
    .text.trim()
    .replace(/^"(.*)"$/, "$1")
    .replace(/^'(.*)'$/, "$1")
    .trim();
  if (wanted === "") return null;
  for (const part of [...parts.filter((part) => part.id === cited), ...parts.filter((part) => part.id !== cited)]) {
    const { text, at } = normalise(part.text);
    const found = text.indexOf(wanted);
    const start = at[found];
    const last = at[found + wanted.length - 1];
    if (found >= 0 && start !== undefined && last !== undefined) return { partId: part.id, start, end: last + 1 };
  }
  return null;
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
