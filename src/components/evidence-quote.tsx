import type { ReactNode } from "react";
import { sourceWords } from "@/lib/format";
import type { EvidenceSource } from "@/lib/search-detail";

// A quote from a person's visible record with where it comes from, as the Search and Misses pages
// show evidence. children follow the source, such as the rest of a note the quote is from.
export function EvidenceQuote({ text, source, children }: { text: string; source: EvidenceSource; children?: ReactNode }) {
  return (
    <figure>
      <blockquote className="border-l-2 border-primary/40 pl-3">“{text}”</blockquote>
      <figcaption className="mt-1 pl-3 text-xs text-muted-foreground">{sourceWords(source)}</figcaption>
      {children}
    </figure>
  );
}
