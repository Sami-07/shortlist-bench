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
  both models. The structured outputs page lists batch processing as supported, and it works: 48 criteria checks
  on Claude Sonnet 5.5 through the Message Batches API on 2026-12-17 all came back as valid JSON of the schema.
- Prompt caching: the shortest prompt that can be cached is 512 tokens on both models, up to 4 breakpoints a request;
  changing `output_config.format` invalidates the cache, so every check sends the same schema. The criteria check
  caches its instructions (about 750 tokens) and each search's criteria. Measured on 200 live Haiku checks: 319,386
  cache-read, 8,364 cache-written and 174,921 uncached input tokens. Batches read the cache too: 17,794 to 19,689
  cache-read tokens in each batch of 12 Sonnet checks.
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

## Hive (DeepSeek V4.1 Flash)

The notes model, DeepSeek V4.1 Flash, is served by **Hive** (thehive.ai, now branded Deploy at deploy.com), not by
DeepSeek's own API. It writes the notes and reads them back blind as their quality gate, and it is a different model
family from the Claude checks (Haiku 5.5 and Sonnet 5.5) on purpose, so they never read their own model's writing. It is also the
criteria check of Full funnel (DeepSeek), which does read notes its own model wrote; the test plan says so. The key is a Hive key, kept in `DEEPSEEK_API_KEY`; the ledger
records the spend under the provider name `deepseek`, capped at $30.

Sources: [OpenAI-compatible chat completions](https://docs.thehive.ai/docs/chat-completions-openai-compatible-llms),
[DeepSeek V4.1 Flash](https://docs.thehive.ai/docs/deepseek-v41-flash) (adding `.md` to a docs URL returns plain
markdown), [pricing](https://deploy.com/pricing). Checked on 2026-12-15 against those pages and with live calls.

| `deepseek-ai/deepseek-v4.1-flash-1214` | Price per MTok |
| --- | --- |
| Input | $0.10 |
| Cache read | $0.003 |
| Output | $0.35 |

**Documented:**

- Endpoint `POST https://api-cdn.thehive.ai/api/v3/chat/completions` in the OpenAI chat-completions format, with
  `Authorization: Bearer <key>`. Virginia (VA1) customers use `https://api-va1.thehive.ai/api/v3/chat/completions`
  instead.
- Keys are created at [thehive.ai/explore?api_keys=1](https://thehive.ai/explore?api_keys=1): Service API Keys, then
  Create API Key; the Secret Key is the bearer token. A key is scoped to the organisation.
- Prices: the pricing page lists DeepSeek-V4.1-Flash-1214 and DeepSeek-V4.1-Flash-1017 at the prices above. No
  off-peak discount is listed. The page renders with JavaScript, so a plain fetch may not show the prices.
- **Thinking is on by default** (`reasoning_effort` defaults to `high`). `reasoning_effort: "none"` turns it off; the
  other values are `low`, `high` and `max`.
- `max_completion_tokens` is the output token cap. No maximum output length is stated. Context is up to 1M tokens.
- `stream` defaults to `false`. `n` supports only 1. `temperature` (default 1), `top_p`, `top_k`, `presence_penalty`,
  `frequency_penalty`, `logprobs` and `max_thinking_tokens` are also accepted. The blind reading sends `temperature: 0`, so
  the same notes read the same way each time; writing keeps the default, for varied notes.
- Default rate limit: **5 requests a second**; above it Hive answers HTTP 429. Higher limits need a request to Hive.
- HTTP **405** means the organisation is out of credit: a positive Organization Credit balance is required.
  `pnpm check` reports a 405 as such.
- There is **no documented endpoint that lists models or reads the balance**, so `pnpm check` confirms the key with one
  tiny paid call (at most 200 prompt and 16 output tokens, reserved at the full input rate: $0.0000256). With the spend
  ledger down it makes no call and reports the key as not checked.

**Observed live only (not in the docs):**

- The model ID `deepseek-ai/deepseek-v4.1-flash-1214` answered. The docs pages describe only
  `deepseek-ai/deepseek-v4.1-flash-1017`; the `-1214` version appears only on the pricing page.
- `response_format: {"type": "json_object"}` was accepted and returned valid JSON. The docs do not mention it.
- With `reasoning_effort: "none"` the call used 0 reasoning tokens.
- With `reasoning_effort: "high"` the usage reports `completion_tokens_details.reasoning_tokens`, and on all ten calls
  of the judge check's trial (2026-12-17) it was below `completion_tokens`: thinking is counted, and so billed, inside
  the output tokens. Those calls thought for 455 to 5,632 tokens, 1,695 on average, and took 3.2 to 27.5 seconds.
- `finish_reason` is `stop` for a whole reply and `length` for one cut off at the token cap, as in the OpenAI format.
  The judge check also reads `content_filter` as a refusal, the OpenAI format's value; no call has returned it.
- The non-streaming response's usage object:
  `{"prompt_tokens":42,"completion_tokens":6,"total_tokens":48,"prompt_tokens_details":{"cached_tokens":0},"completion_tokens_details":{"reasoning_tokens":0}}`.
  The docs show only `prompt_tokens`, `completion_tokens` and `total_tokens`, in the final streamed chunk.

**Unconfirmed:**

- Whether `prompt_tokens` includes `cached_tokens`. The ledger assumes it does, as in the OpenAI format, and prices
  `prompt_tokens - cached_tokens` at the input rate. If Hive counts them separately, the ledger under-counts by $0.10
  per million cached tokens.
- Whether `max_completion_tokens` caps thinking tokens too. The judge check sends both it and `max_thinking_tokens`, and
  reserves for the two added together.
- **Spend limit on the provider side:** billing is pay-as-you-go against Organization Credit, and no user-set spending
  limit is documented. The $30 cap is enforced by the code-side ledger.

**Measured on the 200-person notes sample (2026-12-16).** Each person costs one call to write their notes and one to
read them back blind, the quality gate, both thinking off and in JSON mode, plus a new write and reading for each
person sent back. Under the final prompt, on the accepted calls, a mean of 2,670 input and 333 output tokens to write,
and 2,456 input and 286 output tokens to read back, with 0 reasoning tokens. Hive cached **85% of prompt tokens** on
those 573 calls (the shared instructions at the start of each prompt), and 72.5% over all 7,476 calls the job has
made; caching is Hive's choice, not something the request asks for. 117 of the 200 were accepted on the first write,
78 after writing again (27 of them more than twice), and 5 never in four writes, who keep the notes the previous prompt
wrote. With all of that, 2.87 calls a person. The answered calls cost $0.0898, **$0.000449 per person**; at the
full input rate, without caching, the same tokens would cost $0.2124, **$0.00106 per person**. Projected to 20,000
people: about **$9.0 with caching and $21.2 without**, and 57,300 calls, which take **4.0 hours** at the job's 4
requests a second. `pnpm notes:check` projects $9.93, because it also counts every call Hive did not answer at its
maximum cost: Hive's documentation does not say whether such calls are billed, so the ledger assumes they are. Hive
answered HTTP 429 and 408 a few times; the job paused, and those calls used no one's tries. The whole notes job,
including every pilot run that shaped the prompt and the earlier prompts' notes, cost $1.37. Measuring the blind
reading on its fixed set of 174 notes (`pnpm notes:eval`) cost $0.35 over all its runs.

**Rewrites told what was wrong (2026-12-16).** Since then a write after the first is told what the checks found in
the previous one, a relocation pointer through a district has the person move there rather than to its state or
country, and Ravi writes his own assessment in the first person. The 27 sample people this touched, or who had no
accepted notes under the newest prompt, were written again for $0.0182: 19 accepted on the first write, 5 on the
second, 1 on the third, and 2 never (89 and 3218), who keep the notes an earlier prompt wrote. So 2 of the 200 are
now never accepted under the newest prompt, against 5 before. On 100 people outside the sample, ids spread through
the firm (raw replies kept in `.notes/seed-1`, note chunks removed from the database so it holds only the sample),
58 were accepted on the first write, 31 on the second, 5 on the third, 2 on the fourth and 4 never: **$0.000587 and
2.73 answered calls per person**, with 71% of prompt tokens cached. Projected to 20,000 people: **about $11.7 and
54,600 calls**, and about 800 people (4%) never accepted. Most of those never accepted failed on the checks rather
than on a wrong fact: the blind reading took a district such as Rathmines, Ireland, or Neve Tzedek, Israel, as
somewhere other than its city; the word scan flagged "her" for a man's sister or daughter; and the reading counted
"wants to lead finance next as a senior director", the wording the writer was given, as a step up.

**Those three checks fixed, and ten writes (2026-12-16).** The reading now reports a place in the note's own words
and code maps it to its city; "near her" or "near him" after a sister, daughter or brother in a note with a move is the
relative's; the writer's own words for a wanted role are not a step up; and a person may be written up to ten times,
since at worst about a third of third and fourth writes were accepted. The six people never accepted before, the 2
sample people and the 4 of the 100 outside it, were written again for $0.0029: five on the first write and one (6500) on
the third, so all 200 sample people, and those 100, are now accepted under the newest prompt. On 100 new people outside
the sample, ids spread through the firm (raw replies kept, note chunks removed again), 58 were accepted on the first
write, 25 on the second, 9 on the third, 5 on the fourth, 2 on the fifth, 1 on the sixth and none never: **$0.000539 and
2.84 answered calls per person**, with 72% of prompt tokens cached. Projected to 20,000 people: **about $10.8 and 56,800
calls, 3.9 hours** at 4 requests a second.

The Haiku spot check that reads stored notes back ran with thinking off at low effort, and was a noisy second opinion:
it flagged 89 of a fixed random 200 of the 609 sample notes, 33 of them for a figure the note calls pay (such as "The
pay Simone expects is 240") read as another number, and 95 sentences it listed as unclear read plainly. It now thinks
first at its default effort (`medium`), and unclear sentences no longer count: it flags 28 of the 200 (14%), none for
pay, at $0.000784 a note, and on the fixed set of known errors it catches 67 of 68 wrong, lost or added facts and
flags 7 of 44 right notes, $0.000823 a note. Most of what it still flags is a hint it draws from how the person talks
about their work, such as "hiring account executives" taken as a job. The job has spent $1.11 in all. Counted with Anthropic's free token counting, a person's whole visible record (profile, past-search lines and
notes) is a mean of 692 tokens, median 682 and at most 1,128 in the sample, the same for Claude Haiku 5.5 and Sonnet
5.5.

## TypeSafe (Jev 1.16)

Only the Jev check ([jev-check.md](jev-check.md)) uses it: `POST https://api.typesafe.ai/v1/systemone` with
`{ model: "jev-1.16.0", state, questions }` and the key from `TYPESAFE_API_KEY` as a bearer token. Price, from
docs.typesafe.ai/models (read 2026-12-17): an introductory $0.021 per million input tokens through 2026-12-31; output
tokens are free. The ledger records it as provider `typesafe`, with no cap in code beyond the job's own budget.

## Langfuse (tracing live search)

Sources, read in December 2026: [token and cost tracking](https://langfuse.com/docs/observability/features/token-and-cost-tracking),
the installed SDK's own source (`@langfuse/tracing` and `@langfuse/otel` 6.2.0) and the server's
(`OtelIngestionProcessor.ts` and `calculateModelUsageCosts.ts` in github.com/langfuse/langfuse).

Langfuse Cloud, Europe region (`https://cloud.langfuse.com`), next to the site's functions and database in Frankfurt.
Only the website's live search is traced. The benchmark, the stored examples and every script are not.

- **Off without keys.** `src/instrumentation.ts` registers an OpenTelemetry tracer provider with Langfuse's span
  processor only when `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are both set, on the Node.js runtime. Without
  them nothing is registered and every observation the code creates is a no-op, so the steps of a search never ask
  whether tracing is on. The processor itself reads `LANGFUSE_BASE_URL` and `LANGFUSE_TRACING_ENVIRONMENT`. Built
  without the keys it only warns and then fails every export, which is why the site does not build it then.
- **What a search sends.** One trace, `live-search`: the query and how the search ended (outcome, people found,
  checked and passed, latency, and its cost as the spend ledger counts it, the figure in `live.search`, which counts
  a call that got no answer at its most); the parse as a generation with its instructions, the query and the reply; each
  lane with how many people it found and the first ten ids; the embedding with the query and never the vector; the
  merge; and the criteria check with one generation per person, each holding the request as sent (the instructions,
  the search's criteria and the person's visible record) and the model's reply. A Show more page is a trace of its
  own, `live-page`, with its check. Both carry the session `live-search-<id of the search>`, so a search and its pages
  read as one session, and the id of their own row in `live.search` as the metadata `searchLogId`. Nothing about the
  visitor is sent: no user id, key label or address.
- **Errors.** A step that throws is marked as an error with the error's message, which can quote the first 300
  characters of a provider's reply. A check that got no answer is an error on that person's generation alone.
  Langfuse reads an OpenTelemetry error status as the level `ERROR`.
- **Tokens.** Each model call sends Anthropic's four counts under `input`, `output`, `cache_read_input_tokens` and
  `cache_creation_input_tokens`. Langfuse stores these keys as given, treats each token as counted under exactly one
  of them and sums them into the total, and Anthropic's `input_tokens` already leaves the cached tokens out.
- **Cost.** Each call sends the cost this project computes for it (`src/lib/prices.ts`) as `total`. A cost that is
  sent takes priority over one Langfuse would infer from its own model prices, and a total alone is accepted, so the
  figures in Langfuse are the spend ledger's and no model has to be defined there.
- **Sending.** The processor batches. A Vercel function is frozen once its response ends, so the search route
  flushes the processor in `after()`, once the search is logged. A flush that fails is logged as the search's id and
  the kind of error, and changes nothing the visitor is sent. The processor's request timeout is 5 seconds.
- **One copy of the processor.** Next.js loads the instrumentation file apart from the routes: a route that imports
  it gets a second copy of the module, in which nothing was registered (seen on a production build of Next.js 16.5.1,
  2026-12-22). The route therefore reads the processor from a global the instrumentation file sets.
- **Plan.** Hobby is free and allows 50,000 units a month. A search that checks 50 people is 57 observations.

- **Reading traces back.** Langfuse Cloud removed `GET /api/public/traces` on 2026-11-16 (it answers 410). Observations
  are read from `GET /api/public/v2/observations`, with `fields`, `fromStartTime` and `toStartTime`, and grouped by
  `traceId`.

Checked with one real search on a local production build on 2026-12-22: Langfuse held one trace of 57 observations in
the shape above, each with the search's session, tag and `searchLogId`. It marks `live-search` as the trace's root
although Next.js's own request span, its parent, is not exported. The observations' costs summed to $0.031912, the
cost the page reported.

Checked on Vercel with one real search on the deployed site on 2026-12-22: the whole trace, 57 observations in the
same shape with `live-search`, which ends last, as its root, was in Langfuse within half a minute of the search
ending. Its costs summed to $0.031965, against $0.032 in the search log. A deployment only reads the Langfuse
variables it was built with, and redeploying an earlier deployment keeps that deployment's code.

Not yet checked: a search the visitor leaves mid-way.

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

**Checked again on 2026-12-16, with live calls.** Sources as above, plus
[rate limits (MongoDB-hosted Voyage docs)](https://www.mongodb.com/docs/voyageai/management/rate-limits/).

- **This account has no payment method, so it is limited to 3 requests and 10,000 tokens a minute.** The docs give
  no figure for that case; every API response carries an `x-api-warning` header saying so, and a fourth request within
  the same minute got HTTP 429. The same header says the free tokens still apply after a payment method is added.
  Usage Tier 1 (a payment method added) allows 2,000 requests a minute for both models, 8M tokens a minute for
  `voyage-4` and 2M for `rerank-3`. No rate-limit headers are returned. The code paces itself to the tier it is told
  (`--voyage-tier free` or `1`, default `free`), one pacer for both models, and waits out a 429 with backoff.
- **Embeddings come back at unit length** (measured norm 1.0000 at 512 dimensions; the docs do not say), so cosine
  similarity and dot product agree. A reply is `{object, data: [{object, embedding, index, text}], model, usage:
  {total_tokens}}`. Two one-word queries were reported as 0 tokens; the ledger records what Voyage reports.
- **Tokens per byte, measured on this firm's chunks:** 3.06 bytes a token for profile chunks (years, names, dots),
  4.0 for past-search lines and 4.27 for notes. Requests are planned at 3 bytes a token so they stay under a limit;
  the ledger reserves one token per byte, plus 8 per input, as the most a call can cost.
- `rerank-3`'s limits (32,000-token context, 8,000-token query, 1,000 documents, 600,000 tokens a request) are on the
  reranker page; the reranker API reference listed only `rerank-2.5` and older on this date. A reply is `{object,
  data: [{relevance_score, index}] (best first), model, usage: {total_tokens}}`.
- **The full index needs a payment method.** The firm's chunk text is about 41 MB (20,000 profile chunks of 412 bytes
  on average, 3,713 past-search lines of 152 and 60,555 notes of 533), about 10.5 million tokens at the measured mix:
  about $0.63 at list price, billed $0 inside the 200 million free tokens. At 10,000 tokens a minute that takes about
  17.5 hours; at Tier 1, about 6 minutes of pacing plus request time.
- **Hybrid + rerank on the free tier (measured, 10 dev briefs on the sample):** a search sends `rerank-3` 100 people's
  whole records, a mean of 58,740 tokens ($0.0029 at list price). Under 10,000 tokens a minute that is split into 9 or
  10 requests, one a minute, so a search takes about 9 minutes, of which about 20 seconds is request time; the saved
  latency leaves out our pacing, the spend ledger and any request refused with 429 with the wait after it, but adds
  up the times of the separate requests, so it overstates what one Tier 1 request would take. Time lost to a 5xx
  error, with the backoff after it, stays in. The whole run of 40 searches took about an hour and a half. With a
  payment method a search is one request.

## Vectors in the database

Everything measured in this section was measured on Supabase, the project's database until 17 December 2026 (see
[Supabase](#supabase)); its free plan's limits and settings are Supabase's.

**`halfvec(512)`: 512 dimensions of `voyage-4`, stored as 16-bit floats.** The second measurement of database size
(the 63 MB firm, scaled to 84,300 chunks with notes stored once) puts the whole database at about 325 MB at 512
dimensions, inside Supabase's free 500 MB (Neon's free plan allows 1 GB), so the 104 MB that 256 dimensions would
save is not needed, and their unmeasured cost in quality is not paid. `halfvec` takes `2 x 512 + 8` = 1,032 bytes a vector against 2,056 for
32-bit `vector`, and pgvector indexes it with HNSW and `halfvec_cosine_ops`
([pgvector](https://github.com/pgvector/pgvector)).

**Embeddings are keyed by their text, not by chunk.** `visible.chunk_embedding` holds one row per distinct chunk
text: the SHA-256 of the text as UTF-8, and its vector. A search joins chunks to it on the hash stored for each chunk
in `visible.chunk_search`. The notes job deletes and stores again a person's notes, and at its end every note
chunk under new ids; a note whose text did not change keeps its embedding with no new call, and a rewritten note
simply has none until `pnpm embed` runs again. A text no chunk holds any more keeps its row until `pnpm embed --all`
has embedded everything and deletes it: on 2026-12-16 that deleted 335 such rows, which Vector had scored on every
search. Next to keeping the
vector in `visible.chunk`, this costs about 33 bytes a row for the hash and a 5 MB primary key at 84,300 texts, and
it leaves `visible.chunk` unaltered.

**Measured embedding the 200-person sample (2026-12-16):** 890 distinct chunk texts, 427,828 bytes, 109,789 tokens
(3.90 bytes a token), $0.0066 at list price, 17 requests in about 22 minutes at the free tier's limit. Running it again
embedded nothing and made no call.

**When a chunk matched in Vector (`MATCH_SIMILARITY`, removed in migration `0015_lighter_search`).** On the sample, a dev brief's sentence has
a median cosine similarity of 0.24 to 0.35 with the sample's chunks, a 99th percentile of 0.45 to 0.65 and a best of
0.55 to 0.72. Scored on the 10 dev briefs over the sample (each brief has exactly 6 answer-key people there):

| A chunk matches at | Precision in the top 10 | In the top 30 | Recall in the top 100 |
| --- | --- | --- | --- |
| 0.20 to 0.30 (almost every chunk) | 0.42 | 0.187 | 1.00 |
| 0.40 | 0.42 | 0.197 | 1.00 |
| 0.45 | 0.39 | 0.193 | 1.00 |
| 0.50 | 0.45 | 0.197 | 1.00 |
| **0.55** | **0.49** | **0.197** | 1.00 |
| never (best chunk only) | 0.51 | 0.197 | 1.00 |

0.55, about the top 1% of chunks for a dev sentence, is the best value that keeps the bonus. The differences are a few
people in 100 top-10 places, so check again on the full firm.

**Checked again on the full firm (2026-12-16), now 0.65.** This is a separate sweep, run on the dev set while the
value was being chosen; the pipelines' scores to quote are those of run 11, below. Over all 20,000 people, a dev sentence has a median
similarity of 0.24 to 0.34 with the firm's chunks, a 99th percentile of 0.41 to 0.61 and a best of 0.59 to 0.74, and
0.55 or more holds 0.01% to 3.7% of chunks. Mean over the 10 dev briefs (Hybrid uses the same value for its Vector
lane):

| A chunk matches at | Vector: precision in the top 10 | In the top 30 | Recall in the top 100 | Hybrid: precision in the top 10 | In the top 30 | Recall in the top 100 |
| --- | --- | --- | --- | --- | --- | --- |
| 0.40 | 0.31 | 0.213 | 0.385 | 0.34 | 0.267 | 0.400 |
| 0.45 | 0.30 | 0.217 | 0.391 | 0.31 | 0.270 | 0.398 |
| 0.50 | 0.26 | 0.263 | 0.413 | 0.38 | 0.297 | 0.395 |
| 0.55 | 0.45 | 0.340 | 0.474 | 0.46 | 0.323 | 0.444 |
| 0.60 | 0.53 | 0.377 | 0.509 | 0.46 | 0.347 | 0.468 |
| **0.65** | **0.53** | **0.373** | **0.521** | **0.47** | **0.350** | **0.462** |
| never (best chunk only) | 0.54 | 0.380 | 0.521 | 0.47 | 0.350 | 0.468 |

On the full firm the bonus does not help. For D2 and D9, 3 to 4% of all chunks reach 0.55, so a person with many
loosely similar chunks outranks one with a single close match; D2's precision in the top 10 falls from 0.8 to 0.5. At
0.65 so few chunks match that the bonus hardly ever applies: no bonus at all scored about the same, within one person
in 100 top-10 places, while 0.55 loses 9 of them in Vector. Migration `0015_lighter_search` removed the bonus from
Vector (see below).

**Search over the full firm (measured 2026-12-16, 84,260 chunks).** Before migration `0008_chunk_search`, a dev
search took 3 to 19 seconds in Keyword, 0.8 to 54 seconds in Vector and 4 to 20 seconds in Hybrid, measured in the
database with `explain (analyze, buffers)` as the pipeline login, every brief run twice. Where the time went:

- Keyword ranked every matching chunk with `ts_rank(to_tsvector('english', body), ...)`, so it built the text vector
  again for each one. A dev sentence matches 8,000 to 22,000 chunks (its words joined with OR include common ones
  such as "company"); at about 150 microseconds a text vector, that was 3 to 18 seconds.
- Vector found each chunk's embedding by hashing its text, 84,260 hashes (0.7 seconds on their own), then one index
  lookup per chunk in hash order, which read the 94 MB of embeddings from disk in random order when they were not in
  memory (23 seconds once). Grouping by person then carried each 1 KB embedding along and spilled 72 MB to disk,
  because the free plan gives a query 2 MB of `work_mem`.

`visible.chunk_search` keeps, for each chunk, its person, the hash of its text and its text vector, worked out once
when the chunk is stored (by triggers on `visible.chunk`). Keyword ranks the stored text vectors; Vector scores every
embedding in one sequential read and joins the scores to chunks by the stored hash, read from an index alone; both
score chunks first and group a person and a number by person, so nothing spills. The expression index on
`visible.chunk` is dropped, since nothing searches it now. Rankings are unchanged: on the 10 dev briefs, every top
200 of Keyword and Vector is identical, person and score, to the old SQL on the same data.

| Search, warm, in the database only (not end to end) | Before | After |
| --- | --- | --- |
| Keyword | 2.9 to 18.5 s | 0.09 to 0.52 s |
| Vector | 0.76 to 2.1 s (54 s once, reading from disk) | 0.27 to 0.29 s (2.3 s for the first brief, still reading from disk) |
| Hybrid | 3.7 to 19.5 s | 0.36 to 0.84 s |

The first search after the database has been idle still reads from disk: 3.5 seconds for Keyword and 6.5 for Vector
once. The round trip from the machine running the benchmark adds about 0.15 seconds to each. The migration took 68
seconds on the free plan, most of it working out the text vectors. Creating the triggers locked `visible.chunk` against
writes until the commit, and dropping the old index at the end locked it against reads too, briefly, until the commit;
with `lock_timeout` at 5 seconds, a lock it could not get in time would have rolled the whole migration back. The
database went from 269 MB to 320 MB: `chunk_search` takes 78 MB with its indexes, and the dropped index freed 27 MB.

**End to end, in a saved run.** The figures above are database time only. Run 11 (dev set, all five pipelines,
commit `a8041de`, 2026-12-17) timed each search end to end from the machine running the benchmark, after one untimed
warm-up search per pipeline and with the pipeline order rotated from brief to brief:

| Pipeline | Precision in the top 10 | In the top 30 | Recall in the top 100 | Median latency | 95th percentile | Cost of 10 searches |
| --- | --- | --- | --- | --- | --- | --- |
| Keyword | 0.28 | 0.220 | 0.301 | 1.2 s | 4.5 s | $0 |
| Vector | 0.53 | 0.373 | 0.521 | 5.3 s | 7.9 s | $0.000007 |
| Hybrid | 0.47 | 0.353 | 0.462 | 4.3 s | 9.2 s | $0.000007 |
| Hybrid + rerank | 0.62 | 0.440 | 0.462 | 6.0 s | 10.3 s | $0.032 |
| Funnel retrieval | 0.67 | 0.533 | 0.713 | 8.0 s | 13.2 s | $0.035 |

The end-to-end times are far above the database-only ones, and the warm-up did not close the gap: Vector took 1.8 to
8.2 seconds from brief to brief. The free plan's shared database does not keep the 103 MB of embeddings and the 78 MB
of `chunk_search` in memory between searches, so most searches read them from disk again, and how long that takes
depends on the shared machine at the time. The paid calls add their own time: a median of 0.4 seconds to embed the
query, 1.1 seconds for a rerank and 1.8 seconds for the funnel's Haiku parse.

**No HNSW index.** Exact search over the firm's 84,000 chunks is affordable: about 0.28 seconds in the database. An
HNSW index on them, at an estimated 110 to 130 MB, would take the database from 320 MB to about 430 to 450 MB of the
free 500, and it would make the results approximate. It is not worth it at this size.

**Past: Vector read the signs of each embedding first (migration `0015_lighter_search`, measured 2026-12-17 on
Supabase and a local copy; removed by `0019_exact_vector`, below).** Once the
firm was full, Vector took 5 to 8 seconds when the database had been idle and 1.3 seconds at best. It read all 94 MB
of `chunk_embedding` on every search, and Postgres reads a table larger than a quarter of `shared_buffers` (224 MB on
Supabase's free plan, so 56 MB) through a small ring of buffers, so none of it stayed in memory. `visible.embedding_sign`
kept the sign of each of an embedding's 512 numbers (`binary_quantize`, the rule Voyage uses for its own binary
embeddings), filled by triggers on `chunk_embedding`. Vector read it whole, took the 6,000 chunks with the fewest
signs unlike the query's (`bit_count` of the two signs XORed, ties broken by `body_hash`), and scored only those with
their full embedding, each read through the primary key in a subquery. With a join there, a reviewer saw the planner pick
a hash join over a full read of `chunk_embedding` at `random_page_cost` 4 on a test database; the subquery reads by key
on the local copy at 1.1 and at 4, with and without statistics. The people filter is an `exists`: as an `in`, a filter
of 15,000 people made a hash too large for `work_mem`, and the plan compared every sign with every filtered chunk (it
had not ended after 10 minutes), where `exists` looked each one up by key (0.3 seconds). The Supabase database had `random_page_cost` 1.1 for the owner and the pipeline login.

How near this is to scoring every chunk, by the share of exact best-chunk scoring's top 10 / 100 / 200 / 500 people it
keeps, on a local copy of the visible tables (PGlite, Postgres 19, pgvector 0.8.7). Dev: the 10 dev briefs. Other: 110
unlike queries (40 single chunks, 30 sums of two unrelated chunks, 20 sums of four, 20 random directions). The filter
is 3,000 random people. "Weighed" counts each unlike sign by the size of the query's number there, in 16 steps:

| First step | Scored in full | Dev | Other | Dev, filter | Other, filter |
| --- | --- | --- | --- | --- | --- |
| Plain | 2,000 | 1.00 / 0.976 / 0.956 / 0.872 | 0.90 / 0.855 / 0.825 / 0.756 | 1.00 / 0.999 / 0.990 / 0.939 | 0.97 / 0.948 / 0.937 / 0.903 |
| Plain | 4,000 | 1.00 / 0.995 / 0.993 / 0.958 | 0.94 / 0.909 / 0.893 / 0.859 | 1.00 / 1.000 / 0.999 / 0.990 | 0.99 / 0.980 / 0.974 / 0.964 |
| **Plain** | **6,000** | **1.00 / 1.000 / 0.999 / 0.981** | **0.95 / 0.932 / 0.920 / 0.899** | **1.00 / 1.000 / 1.000 / 0.998** | **1.00 / 0.992 / 0.989 / 0.984** |
| Plain | 8,000 | 1.00 / 1.000 / 1.000 / 0.990 | 0.96 / 0.947 / 0.937 / 0.922 | 1.00 / 1.000 / 1.000 / 1.000 | 1.00 / 0.997 / 0.996 / 0.993 |
| Weighed | 2,000 | 1.00 / 0.999 / 0.996 / 0.962 | 0.96 / 0.922 / 0.902 / 0.854 | 1.00 / 1.000 / 1.000 / 0.985 | 0.99 / 0.974 / 0.967 / 0.945 |
| Weighed | 4,000 | 1.00 / 1.000 / 1.000 / 0.994 | 0.98 / 0.953 / 0.944 / 0.921 | 1.00 / 1.000 / 1.000 / 0.999 | 1.00 / 0.992 / 0.989 / 0.981 |
| Weighed | 6,000 | 1.00 / 1.000 / 1.000 / 0.998 | 0.99 / 0.968 / 0.962 / 0.947 | 1.00 / 1.000 / 1.000 / 1.000 | 1.00 / 0.998 / 0.997 / 0.993 |
| Weighed | 8,000 | 1.00 / 1.000 / 1.000 / 0.999 | 0.99 / 0.978 / 0.972 / 0.961 | 1.00 / 1.000 / 1.000 / 1.000 | 1.00 / 1.000 / 0.999 / 0.998 |

Plain at 6,000 is the smallest that keeps every dev brief's top 100 (one person of the top 200 differs, in one brief).
Most of what it misses among the other queries is in random directions, which no sentence embeds to (0.66 of the top
100 kept); on single chunks it keeps 1.000, on sums of two 0.995, on sums of four 0.973 (weighed: 1.000, 0.999,
0.999). Weighing is more accurate on mixed queries but takes a second pass over the query's numbers that is harder to
follow, and the dev briefs score the same either way.

Measured on the same copy, Vector at depth 100 on the dev briefs:

| Vector | Read after a restart | Read once warm | Time, warm (local) |
| --- | --- | --- | --- |
| Every embedding | 100 MB | 91 MB (the ring) | 0.63 to 0.70 s |
| Signs first, 6,000 scored in full | 60 MB (11 MB of signs, 6 MB of `chunk_search_hash`, 44 MB through the key) | 0 | 0.18 to 0.19 s |

Dev scores by family are unchanged from exact best-chunk scoring (precision in the top 10 / top 30 / recall in the top
100: Vector 0.54 / 0.380 / 0.521, Hybrid 0.47 / 0.350 / 0.466 on the copy). Vectors cut to 256 dimensions were not
tried: Voyage's documentation describes cutting Matryoshka embeddings for `voyage-4-large`, not for `voyage-4`.

**A person's best chunk alone, in Vector (same migration).** Vector used to add 10% for each other chunk at 0.65 or
more, as Keyword adds 10% for each other chunk that shares a word. Counting those chunks needs every chunk scored,
which the first step above avoided, and on queries close to many chunks the bonus moves most of the ranking: with and
without it, the top 100 share 0.16 to 0.67 of their people on 20 single chunks used as queries, and 0.07 to 0.49 on 20
sums of two. The bonus did not help on the full firm (the sweep above: 0.54 /
0.380 / 0.521 without it against 0.53 / 0.373 / 0.521 in Vector), so Vector dropped it. Keyword keeps it: a chunk
matches a word or not, and a person whose chunks match more of the sentence's words is the better match, while a
cosine similarity already grades how close the best chunk is. Keyword also finds every matching chunk through its text
index anyway, so counting them costs nothing. Vector scores every chunk again since `0019_exact_vector`, and still
leaves the bonus out, as it did not help.

**Notes that name a company (same migration).** Finding the notes that name a company through `chunk_search`'s text
index with the name as a phrase matched profiles too, and joining to `visible.chunk` to keep notes read every note's
text: 78 to 110 MB from an idle database on the local copy, for companies of one industry up to every company.
`chunk_note_words`, a text index over notes alone, finds the notes holding every word of the name (`plainto_tsquery`)
before the whole-word pattern checks the name as before: the same notes for each of the copy's 3,000 companies, 23 to
52 MB read once and none after, and 2.6 to 3.3 times faster from an idle database. The funnel's note seats use it.

Storage added by the migration, on the local copy (the real database held 324 MB before it); `0019_exact_vector`
dropped `embedding_sign` and its key again:

| Relation | Size |
| --- | --- |
| `visible.embedding_sign` | 11 MB |
| its primary key | 5.6 MB |
| `chunk_note_words` | 10 MB |
| **In all** | **27 MB** |

**Vector scores every embedding in full (migration `0019_exact_vector`, measured 2026-12-17 on Neon).** The first
step over signs was there because Supabase's free plan could not keep the embeddings in memory. Neon keeps them: a
search that scores all 84,268 embeddings found every page of `chunk_embedding` in memory (12,039 buffers, none read
from disk). Exact scoring is simpler to explain and no longer much slower, so `0019_exact_vector` scores every
embedding in a materialized step, joins the scores to chunks by hash, and ranks each person by their best chunk, as
before. It drops `embedding_sign`, its triggers and its trigger function, and takes back the pipeline's right to run
`binary_quantize`. On Neon, pgvector's functions belong to `cloud_admin` and anyone may run them, so neither 0015's
grant nor that revoke changed anything there.

Vector's top 200, warm, wall time from the development machine through `pg`, 6 stored embeddings used as queries
after 2 warm-up searches; the filters are 3,000 and 15,000 people picked at random:

| Vector | No filter | 3,000 people | 15,000 people |
| --- | --- | --- | --- |
| Signs first (0015) | 0.21 to 0.22 s | 0.22 to 0.23 s | 0.27 to 0.28 s |
| **Every embedding (0019)** | **0.25 to 0.26 s (0.35 once)** | **0.22 to 0.23 s** | **0.26 to 0.29 s** |
| Every embedding, joined without the materialized step | 0.40 to 0.42 s | 0.21 to 0.22 s | 0.35 to 0.36 s |

Without the materialized step, Postgres grouped each chunk with its whole embedding, and with the filter
of 15,000 people sorted 65 MB on disk to do it. On the 6 queries, exact scoring and the signs first share every one
of their top 100 people, and 947 to 997 of their top 1,000.

## Neon

Sources: [pricing](https://neon.com/pricing),
[connection pooling](https://neon.com/docs/connect/connection-pooling).

The project's database since 17 December 2026. Every table was copied from Supabase and checked to match, and
migrations `0001` to `0016` were applied. Measured on 17 December 2026 unless a source is named:

- **The database:** Postgres 18.7 in Frankfurt (AWS `eu-central-1`), pgvector 0.8.7 in the `extensions` schema, at
  most 112 connections.
- **Free plan** (pricing page): 1 GB of Postgres storage per project and 20 GB in all; going over blocks writes and
  deletes nothing. 100 CU-hours of compute per project, 5 GB of egress. Compute suspends after 5 idle minutes, which
  cannot be turned off; the next connection wakes it in a few hundred milliseconds.
- **Connections:** the direct host is `ep-<name>-<id>.<region>.aws.neon.tech`; the pooled host is the same with
  `-pooler` added to its first part. Both take port 5432, and Neon's connection strings carry
  `sslmode=require&channel_binding=require`. The pooled host is PgBouncer in transaction mode, so it keeps no session
  state: no `SET`, no session advisory locks, no SQL `PREPARE`. Migrations and the benchmark, which holds a session
  advisory lock, use the direct host; the site uses the pooled one.
- **Logins:** a role created with `login` and a password connects under its own name. `alter role ... password` takes
  only the password itself: Neon refuses a SCRAM verifier ("Neon only supports being given plaintext passwords"), so
  `pnpm db:logins` sends the password, never printing it.
- **BM25** ([lakebase_text](https://neon.com/docs/extensions/lakebase-text)): version 0.1.3, installed in the
  `extensions` schema by migration `0017_bm25`, with a `lakebase_bm25` index on `visible.chunk_search` (2.3 seconds to
  build, 8 MB). `words <@> to_bm25query(query, index)` is a text's BM25 score negated, with the index's statistics,
  which vacuum brings up to date. An index scan ordered by it stops at `lakebase_bm25.default_limit` texts (1,000 by
  default, 65,535 at most), so Keyword scores every text that shares a word with the query, found through the text
  index; on one sentence that was 36,852 texts, with the same scores as the index scan. `to_bm25query` names its type
  without a schema, so `keyword_people` runs with `extensions` as its search path; that lets Postgres inline
  `bm25_score` into the search, which took 0.18 seconds where setting the path on `bm25_score` instead took 0.28.
  The stemmer keeps "VPs" as "vps", which no text holds, while "VP" is in 11,194 texts, so Keyword drops the plural s
  after a word in capitals from the query. Its step that scores the texts is not materialized as in 0008: on Neon
  that made no difference (0.19 to 0.20 seconds either way, the same top 200). The extension's functions need
  granting to the pipeline login, as 0002 revoked execute on everything this login creates.
- **Keyword and Hybrid with BM25**, as the pipeline login in a transaction that was rolled back, for "VPs of
  Engineering at fintech companies in London", in the database only: Keyword's top 200 in 0.18 to 0.19 seconds, and
  Hybrid (lanes 200 deep, top 100) in 0.25 seconds warm and 2.8 seconds the first time. With `ts_rank` the same
  searches took 0.06 and 0.12 seconds, but "VPs" then matched no text, so they had fewer texts to rank.

## Supabase

The project's database until 17 December 2026, when it moved to Neon. What follows was true of Supabase then, and the
measurements were taken there.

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
- **Custom logins through the pooler:** a role created with `login` and a password works on the shared pooler with
  the user name `<role>.<project ref>`; nothing else needs registering. Checked live on 2026-12-15: `bench_pipeline` and
  `bench_site` on the session pooler (5432), and `bench_site` on the transaction pooler (6543). After a password change, pooled
  connections can briefly keep failing with the old one.
- **Data API exposure** ([securing your API](https://supabase.com/docs/guides/api/securing-your-api)): on existing
  projects, everything created in `public` is granted by default to `anon` and `authenticated`, which the Data API uses.
  This project's migration `0002_close_data_api` revokes those grants and the default privileges behind them; checked
  on the live database afterwards with `has_table_privilege` and `has_function_privilege`. This project has an event
  trigger, `ensure_rls`, that turns on row-level security for new tables in `public` only.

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

Measured since, with the real generator at 20,000 people in PGlite: the hidden facts (people, seats, candidacies,
companies, searches, note plans, answer keys) take about 15 MB with indexes, against 19 MB projected. The visible
people, work history and companies take about 7 MB, against 15 MB projected, because each past-search line is stored
once, as its chunk. The 23,713 profile and past-search chunks take 17.7 MB with the full-text index, before notes and
vectors.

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
[package managers](https://vercel.com/docs/package-managers),
[function regions](https://vercel.com/docs/functions/configuring-functions/region),
[connection pooling with functions](https://vercel.com/kb/guide/connection-pooling-with-functions).

- Functions run in Washington, D.C. (`iad1`) unless configured. `vercel.json` sets `"regions": ["fra1"]` (Frankfurt);
  Hobby allows a single region. Next.js's own `preferredRegion` route option is deprecated in this Next.js version.
- Vercel suggests a short idle timeout (about 5 seconds) for database pools in functions.

- Hobby is free: 100 GB fast data transfer, 1,000,000 function invocations and 4 active CPU-hours a month, functions
  up to 300 seconds, 100 deployments a day, 50 domains per project. Going over pauses the feature for 30 days.
- Vercel picks pnpm from `pnpm-lock.yaml`. Its `lockfileVersion: '9.0'` installs with pnpm 9 or 10; pnpm 10 installs
  this lockfile cleanly with `--frozen-lockfile` (tested locally). To build with exactly pnpm 11.9.0 from the
  `packageManager` field, set `ENABLE_EXPERIMENTAL_COREPACK=1` in the project's environment variables.
