import { sql, type Kysely } from "kysely";
import { retryOnLostConnection, type Database } from "./db";
import { voyageCostUsd } from "./prices";
import { usd } from "./spend";
import { EMBEDDING_MODEL, estimateTokens, VOYAGE_TIERS, type Voyage } from "./voyage";

export type EmbedReport = { embedded: number; alreadyEmbedded: number; tokens: number; costUsd: number; removed: number };

// Embeds the text of every chunk of these people (null: everyone) that has no embedding yet, and
// stores each by the SHA-256 of its text, a batch at a time. Safe to stop and run again: a
// finished batch is never paid for twice, and the same text under any chunk id shares one
// embedding, so chunks the notes job stores again under new ids keep theirs. Embedding everyone
// then deletes the embeddings of texts no chunk holds any more, which Vector would still score.
export async function embedChunks(
  { db, voyage, log }: { db: Kysely<Database>; voyage: Voyage; log: (line: string) => void },
  { personIds }: { personIds: number[] | null },
): Promise<EmbedReport> {
  const { rows } = await retryOnLostConnection(() =>
    sql<{ hash: Buffer; body: string; embedded: boolean }>`
      select distinct on (hash) hash, body,
        exists (select from visible.chunk_embedding as embedding where embedding.body_hash = hash) as embedded
      from (
        select sha256(convert_to(body, 'UTF8')) as hash, body
        from visible.chunk
        where ${personIds}::integer[] is null or person_id = any(${personIds}::integer[])
      ) as chunk
      order by hash
    `.execute(db),
  );
  const pending = rows.filter((row) => !row.embedded);
  const report: EmbedReport = { embedded: 0, alreadyEmbedded: rows.length - pending.length, tokens: 0, costUsd: 0, removed: 0 };

  const batches = voyage.embeddingBatches(pending, (row) => row.body);
  const planned = pending.reduce((sum, row) => sum + estimateTokens(row.body), 0);
  const bytes = pending.reduce((sum, row) => sum + Buffer.byteLength(row.body), 0);
  const limit = VOYAGE_TIERS[voyage.tier];
  const minutes = Math.max(batches.length / limit.requests, planned / limit.tokens);
  log(
    `${pending.length} texts to embed (${bytes} bytes), ${report.alreadyEmbedded} already embedded, in ${batches.length} requests. ` +
      `Projected at 3 bytes a token: ${planned} tokens, ${usd(voyageCostUsd(EMBEDDING_MODEL, planned))} at list price ` +
      `(${usd(voyageCostUsd(EMBEDDING_MODEL, bytes))} if every byte were a token), ` +
      `taking at least ${Math.ceil(minutes)} minutes at the ${voyage.tier} tier's rate limit.`,
  );

  for (const [i, batch] of batches.entries()) {
    const { embeddings, call } = await voyage.embed(
      batch.map((row) => row.body),
      "document",
    );
    const values = batch.map((row, j) => {
      const embedding = embeddings[j];
      if (!embedding) throw new Error(`Voyage returned ${embeddings.length} embeddings for a batch of ${batch.length} texts`);
      return { body_hash: row.hash, embedding: JSON.stringify(embedding) };
    });
    await retryOnLostConnection(() =>
      db
        .insertInto("visible.chunk_embedding")
        .values(values)
        .onConflict((conflict) => conflict.column("body_hash").doNothing())
        .execute(),
    );
    report.embedded += batch.length;
    report.tokens += call.inputTokens;
    report.costUsd += call.costUsd;
    log(
      `Batch ${i + 1} of ${batches.length}: ${batch.length} texts, ${call.inputTokens} tokens, ${usd(call.costUsd)}; ` +
        `${report.embedded} of ${pending.length} done, ${report.tokens} tokens and ${usd(report.costUsd)} so far`,
    );
  }

  if (personIds === null) {
    const { numDeletedRows } = await retryOnLostConnection(() =>
      db
        .deleteFrom("visible.chunk_embedding as embedding")
        .where(({ not, exists, selectFrom }) =>
          not(exists(selectFrom("visible.chunk_search as chunk").whereRef("chunk.body_hash", "=", "embedding.body_hash"))),
        )
        .executeTakeFirst(),
    );
    report.removed = Number(numDeletedRows);
  }
  return report;
}
