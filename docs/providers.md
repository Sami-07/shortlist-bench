# Provider facts

Checked on **2026-12-15** against each provider's own documentation. Prices are list prices in US dollars per million
tokens (MTok). Anything the documentation did not state is marked **unconfirmed**. `src/lib/prices.ts` uses the
prices below; update both together.

## Anthropic (Claude API)

Sources: [models overview](https://platform.claude.com/docs/en/about-claude/models/overview),
[pricing](https://platform.claude.com/docs/en/about-claude/pricing),
[effort](https://platform.claude.com/docs/en/build-with-claude/effort),
[API versions](https://platform.claude.com/docs/en/api/versioning),
[get a model](https://platform.claude.com/docs/en/api/models/retrieve),
[structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs),
[rate and spend limits](https://platform.claude.com/docs/en/api/rate-limits).

| | Claude Haiku 5.5 | Claude Sonnet 5.5 |
| --- | --- | --- |
| API model ID | `claude-haiku-5-5` | `claude-sonnet-5-5` |
| Input | $0.10 (prompts up to 100,000 tokens), $0.50 (over 100,000) | $2 |
| Output | $0.50 (up to 100,000), $2.50 (over 100,000) | $10 |
| 5-minute cache write | $0.125 (up to 100,000), $0.625 (over) | $2.50 |
| Cache read | $0.01 (up to 100,000), $0.05 (over) | $0.10 |
| Batch API | 50% off every rate above, cache rates included | 50% off |
| Context window, max output | 1M tokens, 128K tokens | 1M tokens, 128K tokens |
| Default effort | `medium` | `high` |
| Turning thinking off | `thinking: {"type": "disabled"}` is accepted at `high` effort or below | `"disabled"` returns 400; use `thinking: {"type": "between_tools"}` at `low`, `medium` or `high` |

- Both IDs are current, pinned snapshots, with retirement not sooner than October 2027 (Haiku) and September 2027
  (Sonnet). The names in the design are correct.
- For Haiku, the prompt length that picks the price tier counts input, cache-write and cache-read tokens together, and
  each request is priced on its own.
- API version header: `anthropic-version: 2026-10-21`. This version **removes `temperature`, `top_p` and `top_k`**:
  sending any of them returns 400 on every model. This confirms the decision not to send temperature.
- Effort is set with `output_config.effort` (`low`, `medium`, `high`, `xhigh`, `max`).
- Structured outputs: `output_config.format` with `type: "json_schema"` and a `schema`; no beta header; supported on
  both models. Whether structured outputs work inside the Message Batches API is **unconfirmed**.
- `GET /v1/models/{model_id}` returns the model's `lifecycle` (`active`, `deprecated`, `retired`) and capabilities.
  `pnpm check` uses it to confirm both models exist without spending anything.
- There is no free tier. Credits are bought in the Console, minimum $5.
- Start-tier rate limits for each of Haiku 5.5 and Sonnet 5.5: 4,000 requests, 2,000,000 input tokens and 400,000
  output tokens per minute. New organisations may start on a lower Evaluation tier. Message Batches (Start tier): 1,000
  requests per minute, 200,000 requests in the queue, 100,000 requests per batch.
- **Spend limit on the provider side:** organisations can set their own *monthly* spend limit below the tier cap at
  [platform.claude.com/spending/spend-limits](https://platform.claude.com/spending/spend-limits) ("Adjust limit" or
  "Set limit" next to "Monthly spend limit"). Once reached, requests return HTTP 400 `invalid_request_error`. The Start
  tier cap is $500 a month. Because the provider's limit is monthly, not lifetime, the code-side ledger is what holds
  the $15 total; the provider-side limit is the backstop.

## DeepSeek

Sources: [models and pricing](https://api-docs.deepseek.com/quick_start/pricing),
[chat completion](https://api-docs.deepseek.com/api/create-chat-completion),
[list models](https://api-docs.deepseek.com/api/list-models),
[user balance](https://api-docs.deepseek.com/api/get-user-balance).

| `deepseek-flash` (DeepSeek-V4.1-Flash-1214) | Peak | Off-peak |
| --- | --- | --- |
| Input, cache hit | $0.006 | $0.003 |
| Input, cache miss | $0.30 | $0.15 |
| Output | $1.20 | $0.60 |

- `deepseek-flash` is the current name. The older `deepseek-v4-flash` still works and bills at the same price.
- Base URL `https://api.deepseek.com` (OpenAI-compatible format). Context 1M tokens, max output 384K. Concurrency
  limit for `deepseek-flash`: 2,500.
- **Peak hours** are 01:00 to 04:00 and 06:00 to 10:00 UTC, Monday to Friday (06:30 to 09:30 and 11:30 to 15:30 IST).
  All other hours are off-peak at half price, including weekends and Chinese public holidays. The ledger does not know
  the holidays, so a call on one is counted at the peak price: over-counted, never under-counted.
- **Thinking is on by default.** Turn it off with `thinking: {"type": "disabled"}` (or `reasoning_effort: "none"`).
- **JSON mode:** `response_format: {"type": "json_object"}`, and the prompt itself must ask for JSON. If the output
  is not valid JSON the content can come back as blank spaces with `finish_reason: "stop"`, so blank responses must be
  retried. Whether the prompt must also contain an example is **unconfirmed** (the spec said so; the current page only
  says the prompt must instruct the model to produce JSON).
- `temperature` is accepted (0 to 2, default 1) and has no effect in thinking mode.
- Usage fields: `prompt_cache_hit_tokens`, `prompt_cache_miss_tokens`, `completion_tokens`.
- `GET /models` and `GET /user/balance` let `pnpm check` confirm the key, the model and the balance for free.
- **Spend limit on the provider side:** no user-set spending limit is documented; this is **unconfirmed**. DeepSeek is
  prepaid, so the only provider-side limit is the balance itself. With about $90 on the account, the $30 cap is
  enforced by the code-side ledger only.
- Rough cost of the notes job (an estimate to replace with measured numbers from the 200-person sample): 20,000 calls
  at about 600 input and 500 output tokens is 12M input and 10M output tokens, about $15.60 at peak or $7.80 off-peak.

## Voyage AI

Sources: [pricing](https://docs.voyageai.com/docs/pricing),
[embeddings](https://docs.voyageai.com/docs/embeddings),
[embeddings API](https://docs.voyageai.com/reference/embeddings-api),
[reranker](https://docs.voyageai.com/docs/reranker),
[reranker API](https://docs.voyageai.com/reference/reranker-api),
[rate limits](https://docs.voyageai.com/docs/rate-limits).

| Model | Price | Free tokens per account |
| --- | --- | --- |
| `voyage-4` (embeddings) | $0.06 | 200 million |
| `rerank-3` (reranker) | $0.05 | 200 million |

- Both names in the design are current. `rerank-3` is the reranker Voyage recommends for most uses (`rerank-3-lite` is
  the faster one). `voyage-4-large` ($0.12) and `voyage-4-lite` ($0.02) carry the same 200 million free tokens.
- `voyage-4`: context 32,000 tokens; `output_dimension` 256, 512, 1024 (default) or 2048; `output_dtype` `float`
  (default), `int8`, `uint8`, `binary` or `ubinary`; `input_type` `query` or `document`; up to 1,000 inputs and
  320,000 tokens per request. Endpoint `POST https://api.voyageai.com/v1/embeddings`; usage is `usage.total_tokens`.
- `rerank-3`: context 32,000 tokens; up to 1,000 documents; query up to 8,000 tokens; at most 600,000 total tokens
  per request (query tokens times documents plus all document tokens). Endpoint `POST https://api.voyageai.com/v1/rerank`.
- Batch API: 33% off, 12-hour window, and **free tokens do not apply** to it. Use the normal endpoint while inside the
  free allowance.
- Basic-tier rate limits: `voyage-4` 8M tokens and 2,000 requests per minute; `rerank-3` 2M tokens and 2,000
  requests per minute. Limits for an account with no payment method are **unconfirmed**.
- Embedding the full set is well inside the free allowance: about 100,000 chunks at roughly 150 tokens each is about
  15 million tokens, under 8% of the 200 million.
- The ledger records Voyage at list price so cost-per-search numbers are honest, but Voyage has no cap in code.

## Supabase

Sources: [pricing](https://supabase.com/pricing),
[database size](https://supabase.com/docs/guides/platform/database-size),
[connecting to Postgres](https://supabase.com/docs/guides/database/connecting-to-postgres),
[HNSW indexes](https://supabase.com/docs/guides/ai/vector-indexes/hnsw-indexes),
[pgvector 0.7.0 on Supabase](https://supabase.com/blog/pgvector-0-7-0),
[pgvector](https://github.com/pgvector/pgvector).

- **Free plan:** 500 MB database per project, 2 active projects, paused after 1 week of inactivity, 5 GB egress,
  shared CPU with 500 MB RAM, 1 GB file storage. A new project already uses about 40 to 60 MB for schemas and
  extensions.
- Going over 500 MB does not make the database read-only. Read-only mode starts when the fixed 2 GB disk is 95% full.
  The 500 MB is a billing quota: if the *average* size over the billing period is over it, requests can get HTTP 402
  under fair use until the next cycle or an upgrade.
- **Pro plan:** $25 a month, 8 GB disk per project included.
- pgvector: new projects ship 0.7.0 or later, which has `halfvec` (16-bit floats, `2 * dimensions + 8` bytes each),
  HNSW on `halfvec` up to 4,000 dimensions with `halfvec_cosine_ops`. Enable with
  `create extension vector with schema extensions;`.
- **Connections:** the direct connection is IPv6-only on Free and Pro. From a laptop on IPv4, use the **session
  pooler** string (port 5432 on `aws-[N]-[region].pooler.supabase.com`). From Vercel functions, use the **transaction
  pooler** (port 6543), which does not support prepared statements or session state.
- **TLS:** Supabase recommends at least `sslmode=require`, which encrypts but does not verify the server. Full
  verification needs the project's root certificate from Database settings. `src/lib/db.ts` encrypts by default
  without verifying; a connection string that sets `sslmode` itself takes precedence (the `pg` driver treats
  `require` as `verify-full`, so that also needs the certificate).

### Database size at 20,000 people

**Verdict: as designed, it does not fit with a safe margin.** It comes to about 470 to 490 MB of the 500 MB free
limit before any benchmark runs, answer keys or search logs are stored. Two small design changes bring it to about
335 MB (see "Ways to reduce it" below).

How this was measured: a scratch script built the planned tables in PGlite (Postgres with pgvector 0.8.7, the same
on-disk format as Supabase) and filled them with synthetic data shaped like the plan: 21,053 people, 99,945 chunks
(one profile chunk each, 2 to 4 notes of 40 to 150 words plus a context line, a past-search line for 3 in 4 people),
random 512-dimension unit vectors, 3 to 5 seats each, and the hidden-facts schema. It then built an HNSW cosine index
on `halfvec(512)`, a GIN full-text index on `to_tsvector('english', body)` and B-tree indexes on the id columns, and
read `pg_total_relation_size` for every table and index.

The arithmetic, per chunk:

- **Row:** 24-byte tuple header + 12 bytes of ids + about 8 bytes of chunk kind + 654 bytes of text (650 characters
  on average plus a 4-byte header) + 1,032 bytes of vector (`2 x 512 + 8`) = about 1,730 bytes. Measured average:
  1,728 bytes. 99,945 rows take 175 MB on disk (157.5 MB main table plus about 18 MB of TOAST for the longest rows).
- **HNSW index:** each entry holds its own copy of the vector (1,032 bytes) plus a header and a neighbour list of
  `2 x m = 32` pointers at 6 bytes each, so about 1,300 bytes; six fit on an 8 KB page. Measured: 130.2 MB.
- **Full-text index (GIN):** measured 39.9 MB. The synthetic text uses a made-up vocabulary, so the real figure may
  differ somewhat; it is the least certain number here.
- **B-tree indexes on chunks:** 3.3 MB.

| Part | Measured |
| --- | --- |
| Chunks: rows and TOAST | 175 MB |
| Chunks: HNSW index | 130 MB |
| Chunks: full-text index | 40 MB |
| Chunks: B-tree indexes | 3 MB |
| Visible record: notes table (the note text again) | 47 MB |
| Visible record: people, work history, past-search entries, companies, with indexes | 15 MB |
| Hidden facts: people, seats, candidacies, companies, fact-to-note mapping, with indexes | 19 MB |
| **Data and indexes** | **430 MB** |
| Supabase's own schemas and extensions in a new project | 40 to 60 MB |
| **Projected Supabase database size** | **about 470 to 490 MB** |

That leaves 10 to 30 MB (2 to 6%) for everything the later steps add, which is not enough to rely on.

**Ways to reduce it** (each measured at 10,000 chunks and scaled up by ten):

| Change | Saves | Projected size | Cost |
| --- | --- | --- | --- |
| Store embeddings at 256 dimensions, not 512 (`voyage-4` supports 256) | about 104 MB | about 375 MB | Some retrieval quality; size of the loss unmeasured |
| Store note text once: the chunk row is the note, instead of a separate notes table repeating it | about 42 MB | about 440 MB | None; one less copy of the same text |
| **Both** | **about 147 MB** | **about 335 MB** (33% headroom) | As above |
| No HNSW index: exact vector search by scanning all chunks | about 130 MB | about 350 MB | Slower vector search; recall becomes exact. Latency on the free plan's shared CPU and 500 MB RAM is unmeasured |
| Supabase Pro | not needed | 8 GB included | $25 a month |
| Fewer people (for example 15,000) | about a quarter | about 370 MB | A smaller firm than planned |

Not measured: how long the HNSW build takes on the free plan's shared CPU and 500 MB of RAM (it took 26 minutes in
PGlite on a laptop), and the `maintenance_work_mem` Supabase allows for it.

## Vercel

Sources: [Hobby plan](https://vercel.com/docs/plans/hobby),
[package managers](https://vercel.com/docs/package-managers).

- Hobby is free: 100 GB fast data transfer, 1,000,000 function invocations and 4 active CPU-hours a month, functions
  up to 300 seconds, 100 deployments a day, 50 domains per project. Going over pauses the feature for 30 days.
- Vercel picks pnpm from `pnpm-lock.yaml`. Its `lockfileVersion: '9.0'` installs with pnpm 9 or 10; pnpm 10 installs
  this lockfile cleanly with `--frozen-lockfile` (tested locally). To build with exactly pnpm 11.9.0 from the
  `packageManager` field, set `ENABLE_EXPERIMENTAL_COREPACK=1` in the project's environment variables.
