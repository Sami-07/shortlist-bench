import { z } from "zod";

// A stand-in for Voyage's embeddings and rerank endpoints in tests, answering in the shape the
// real API returned on 2026-12-16. Embeddings are a unit-length bag of words, so texts that share
// words are similar; a rerank score is the share of the query's words a document holds. It
// counts one token per word.
export function fakeVoyage(): { fetch: typeof globalThis.fetch; requests: { url: string; body: unknown }[] } {
  const requests: { url: string; body: unknown }[] = [];
  const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const embed = (text: string, dimensions: number) => {
    const vector = new Array<number>(dimensions).fill(0);
    for (const word of words(text)) {
      let hash = 0;
      for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % dimensions;
      vector[hash] = (vector[hash] ?? 0) + 1;
    }
    const length = Math.hypot(...vector) || 1;
    return vector.map((value) => value / length);
  };
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body: unknown = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
    requests.push({ url, body });
    if (url === "https://api.voyageai.com/v1/embeddings") {
      const { input: texts, output_dimension } = z.object({ input: z.array(z.string()), output_dimension: z.number() }).parse(body);
      return reply({
        object: "list",
        data: texts.map((text, index) => ({ object: "embedding", embedding: embed(text, output_dimension), index, text: null })),
        model: "voyage-4",
        usage: { total_tokens: texts.reduce((sum, text) => sum + words(text).length, 0) },
      });
    }
    if (url === "https://api.voyageai.com/v1/rerank") {
      const { query, documents } = z.object({ query: z.string(), documents: z.array(z.string()) }).parse(body);
      const asked = new Set(words(query));
      const scored = documents.map((document, index) => {
        const held = new Set(words(document));
        return { relevance_score: [...asked].filter((word) => held.has(word)).length / asked.size, index };
      });
      return reply({
        object: "list",
        data: scored.toSorted((a, b) => b.relevance_score - a.relevance_score),
        model: "rerank-3",
        usage: { total_tokens: words(query).length * documents.length + documents.reduce((sum, document) => sum + words(document).length, 0) },
      });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch, requests };
}
