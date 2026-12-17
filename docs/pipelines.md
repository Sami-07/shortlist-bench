# The pipelines

Every pipeline is called through `search()` in `src/lib/pipelines.ts` and reads the visible record only, through
the `bench_pipeline` login ([data.md](data.md)).

The site calls the pipelines by plainer names, set once in `PIPELINE_LABELS` in `src/lib/pipelines.ts`:

| On the site | In the code and these docs |
| --- | --- |
| Keyword search | Keyword (`keyword`) |
| Meaning search | Vector (`vector`) |
| Hybrid search | Hybrid (`hybrid`) |
| Hybrid search + reranker | Hybrid + rerank (`hybrid_rerank`) |
| Criteria search | Funnel retrieval (`funnel`) |
| Criteria search + AI check (Claude Haiku), (Claude Sonnet), (DeepSeek) | Full funnel (`full_funnel_haiku`, `full_funnel_sonnet`, `full_funnel_deepseek`) |
| AI check; keeps reading until people stop fitting; checks only the first 50 | criteria check; adaptive review; fixed review |
| Right people found; right in the first 10; right people at the top | recall at 100; precision at 10; R-precision |
| Test searches, practice searches, the right people | test briefs, dev briefs, the answer key |
| Clear; too close to call | settled; not settled |

## Pipeline interface

Every pipeline is called through `search()` in `src/lib/pipelines.ts`: a pipeline name, a query,
a limit and optionally the people to search in, plus one object with what the pipeline needs: a Voyage client for
the pipelines that embed or rerank, a query parser for the funnels, a criteria checker for each full funnel, a callback
that receives each person's check as soon as it is done, and optionally a clock. Ranked people, latency and
usage come out, and for the funnel its criteria and lanes. Usage lists every paid call with its tokens, cost and
time, and each goes through the spend ledger.

Search runs as functions in the `visible` schema (`keyword_people` with `bm25_score`, `vector_people`, `hybrid_people`),
each granted to the pipeline login by name and running with its rights, so they read the visible record and nothing
else.

## Keyword (the legacy baseline)

Postgres full-text search over chunks: for now one profile chunk per
person, holding a context line, the headline, the location and the whole visible work history with each company's
visible details, one chunk per past-search line, and one chunk per written note. A full recruiter sentence is reduced
to its stemmed words, and every chunk holding at least one of them matches, because requiring every word would match
almost nobody. Each matching chunk is scored with BM25, the ranking search engines such as Elasticsearch use by
default, from Neon's `lakebase_text` extension with its default settings (k1 1.2, b 0.75). In plain words: a word
counts for more the fewer chunks hold it, so "fintech" (in 2,869 chunks) outweighs "company" (in 7,219); each repeat
of a word in a chunk adds less than the one before; and a match in a short chunk counts for more than the same match
in a long one. The counts behind this come from a BM25 index over every chunk, which Postgres brings up to date when it
vacuums the table. A person scores their
best chunk plus 10% for each other matching chunk. Before stemming, the sentence loses the plural s after a word in
capitals ("VPs" becomes "VP", "CTOs" becomes "CTO"): the stemmer keeps "VPs" as "vps", which no chunk holds. Until 17
December 2026 Keyword ranked chunks with Postgres's built-in `ts_rank` instead ([test-plan.md](test-plan.md)). Each
chunk's text vector is stored once, in `visible.chunk_search`, so a search scores chunks without rebuilding them (see
[providers.md](providers.md) for the timings).

## Vector

Every chunk is embedded once with Voyage's `voyage-4` at 512 dimensions and stored as a 16-bit
`halfvec`, keyed by the SHA-256 of its text, so a chunk stored again under a new id, as the notes job does, keeps its
embedding (the size and the key are explained in [providers.md](providers.md)). A search embeds the
recruiter's sentence as a query and scores each person by their best chunk's cosine similarity. Every chunk is
scored in full, with no index and no first pass, so the ranking is exact. Until 17 December 2026 a first pass over
the sign of each embedding's numbers picked the 6,000 nearest chunks to score in full ([providers.md](providers.md)).
Unlike Keyword, it adds nothing for a person's other close chunks (see [providers.md](providers.md) for why
and the measurements). `pnpm embed` is resumable: it embeds only texts
with no embedding yet, a batch at a time, so a stopped run carries on and a second run pays nothing.

## Hybrid

Keyword's and Vector's rankings of people fused with reciprocal rank fusion in one database
function: each person scores 1 / (60 + rank) in each of the two rankings, over each one's top 200, and the sums are
ranked. Rank fusion needs no tuning between the two very different scores; 60 is the constant from the paper that
introduced it.

## Hybrid + rerank

Hybrid's top 100 people, reordered by Voyage's `rerank-3` reading each person's whole
visible record (every chunk of theirs: profile, past searches, then notes) against the sentence. Reordering inside the
top 100 cannot change recall in the top 100; it can only move answer-key people into the top 10 and top 30.

## Funnel retrieval

`funnel`, in `src/lib/funnel.ts`. The funnel without its criteria check: it parses
the sentence into criteria, searches a structured lane and a notes lane at the same time, and merges them into one
pool. `funnel()` runs the first two steps as two branches at the same time (parse, then search the structured lane;
embed, then search the notes lane), then merges. There is no reranker: on the dev briefs the merged order put as many
right people in the top 10 and 30 as the reranker's order did, for one paid call and about 1.5 s less
([tuning.md](tuning.md)).

1. **Parse.** Claude Haiku 5.5 turns the sentence into criteria (`src/lib/funnel-criteria.ts`), with structured
   outputs, effort fixed at `low`, and no temperature (the API version this project uses rejects it). Each criterion
   has a **kind**, a **field**, a **value** and a **must-have** flag. The value is a list, and any one item meets it
   ("VP or SVP"). Must-have is false only when the sentence marks a preference ("ideally", "a plus").
   - *Structured* fields describe the one seat the sentence is about, and can be checked against work-history rows
     and company records: `years` ("current", or one or more ranges such as "2019-2022"; "in 2015 or 2021" is two), `function`, `level`, `industry`,
     `funding_stage`, `ownership`, `revenue`, `headcount`, `headquarters`.
   - *Semantic* fields only notes and past-search lines hold: `relocation`, `availability`, `pay`, `next_role`,
     `past_search` (one candidacy: the kind of search, the stage reached, placed or not, and why), and `other`.

   The reply is checked in code: every field must be known, a field with a fixed list (functions, levels,
   industries, stages, ownerships, bands, availabilities) takes only its values, and each years value must be
   "current" or a range ending by 2026. A schema that allowed only each field's own values made a grammar the API refused as too
   large, so the schema fixes the shape and code checks the values. A reply that fails a check, no criteria, a
   refusal, a reply cut off at its token limit or an API error stops the search with a `QueryParseError` that names
   the query and the reason. The prompt explains each field in general terms; it holds no sentence from any brief.
   Its rules were tuned on the 10 dev briefs only: each one answers a dev brief's wording or a mistake seen parsing
   one, and rules no dev brief needed were taken out. Parsed live on 2026-12-16, all 10 gave the right criteria.
   The parsed criteria are part of the search result, for the criteria check and the Search page.
2. **Two lanes, in parallel.** The query is parsed and embedded at the same time. The notes lane starts as soon as
   the embedding is back and the structured lane as soon as the criteria are, so neither waits for the other. If one
   branch fails, the search waits for the other to finish, so every paid call it started reaches the spend ledger,
   then fails with the first branch's error (the parse branch's if both fail).
   - **Structured lane:** work-history rows joined to their company's record, in plain SQL from the pipeline login.
     When the criteria hold a must-have company detail (industry, stage, ownership and so on), a note that names a
     company the person's work history lacks ("New job: VP Engineering at Wren Freight"), as whole words, counts as one
     more row: the current seat at that company, with the note's text as its title. A company that one of their
     past-search lines names, in a search they were not placed in, is that search's client, not their job, and gives
     no seat. Only companies whose record meets, or lacks,
     every such detail are looked for. This finds people whose newest job only a note gives.
     *Hard filters*, applied to the same row: must-have **years**, as overlap (a row from 2021 to 2024 meets
     "2019-2022"; "current" is the row with no end year), and must-have **industry**. Both are reliable in the record:
     every row has its years, and no company lacks its industry. *Soft boosts* for everything else in the seat:
     **function** and **level**, read from the title by patterns a recruiter would use ("VP, Eng", "Chief Technology
     Officer"; "Head of" counts as VP or SVP), and **funding stage, ownership, revenue, head count and
     headquarters**. In a real CRM these are unreliable (titles come in many forms, and company records lack some
     details), so they only raise a score and never exclude anyone: a strict title filter would drop the Head of
     Engineering who is a real VP. The title patterns cover the title forms that appear in the firm's visible records
     (all 97 distinct titles map to the right function and level), so this lane reads titles better than it would in
     a real, messier CRM. A matching must-have adds 1 to the row's score and a matching preference 0.5; a company detail
     the record lacks adds half of that, since it may match, and a detail that does not match adds nothing. Years or
     industry given only as a preference become boosts too. A person scores their best row. People who tie share
     the middle rank of their tie, so a large tie, which says little, weighs little in the merge. The lane keeps
     its top 1,000.
   - **Notes lane:** Vector over every chunk (profiles, notes, past-search lines) for the whole sentence, with no
     filter, so it finds people whose facts are only in notes or whose work history is stale. It keeps its top 1,000.
     Keyword is left out: on the dev briefs it added people who share the sentence's words but not its meaning.
3. **Merge.** Reciprocal rank fusion: the notes lane adds 1 / (60 + rank) for each person it found and the
   structured lane twice that, since it matched the seat on the CRM's own fields. Someone both lanes found ranks
   above someone only one found at the same place. The best 1,000 form the **pool**. When a past search is a
   must-have, only people with a past-search line stay in it: the firm's past searches are its own complete record. The
   parser writes a search for people the firm never had in a past search ("never contacted by us") as `other`, not as
   a past search, so it keeps everyone.
   The result also says which people each lane found, which the Misses page uses to tell a person a hard filter
   excluded.

Every setting that can be tuned (the depths of each lane, the pool of 1,000, the merge constant and the structured
lane's weight, the boost weights) is `FUNNEL_SETTINGS` in `src/lib/funnel.ts`. The parsing model and effort are fixed in
`src/lib/funnel-criteria.ts`. A run that includes the funnel saves both as `funnel` in its settings. Settings are tuned on the dev briefs only. A sentence
about two different jobs ("moved from fintech into healthtech") is read as one seat plus `other`, which only the notes
lane and the criteria check see.

## Full funnel

`full_funnel_haiku`, `full_funnel_sonnet` and `full_funnel_deepseek`, in `src/lib/full-funnel.ts`. The funnel's
three steps, then two more. The model that checks is Claude Haiku 5.5, Claude Sonnet 5.5, or DeepSeek V4.1 Flash on
Hive. The checker is not the only difference: each search reads the brief into criteria itself (step 1), and the
parsing model can read the same sentence differently from one search to the next. So two full funnels can check
different criteria for the same brief, and rank people differently before any check. In a test run the Sonnet funnel
is the exception: `pnpm bench:complete` checks it on Haiku's criteria and order
([benchmark.md](benchmark.md#a-test-run-in-two-steps)).

4. **Check.** The pool is checked in pages, in the funnel's order, the people of a page at the same time (`Review`,
   saved with the run as `criteriaCheck`). The review stops at the end of a page once the last people it judged,
   as many as a set number of pages holds, all failed a must-have, or at a set depth; a person whose check was refused,
   cut off or got no answer was not judged and counts neither way. There are two (`REVIEWS`): **fixed** is one page of
   the top 50, which live search and the stored examples ask for by name (live search's Show more then checks the
   next 50 of the same order, a page per click: [site.md](site.md)); **adaptive**, the benchmark's default, goes on in
   pages of 10 until 40 people judged in a row fail, up to 1,000. On the dev briefs
   adaptive found far more right people on broad searches, but reviewed nearly four times as many and, a page at a
   time, took several times as long ([tuning.md](tuning.md)). Each person is read from the
   visible record (`src/lib/visible-record.ts`): profile, notes oldest first with their dates, past-search lines, and
   the CRM's record of every company a note or past-search line names, as whole words, that the work history does not.
   The model reads one person per call (`src/lib/criteria-check.ts`) and gives, for every criterion, pass or fail, the
   part it relied on and a quote from it. On Claude the reply may use at most 5,000 output tokens on Haiku and 3,000 on
   Sonnet (`CHECK_SETTINGS`), with adaptive thinking at medium effort. The instructions and the search's criteria are the same for every person, so
   both are cached; only the record is read at full price. Every quote is looked for in the stored text
   (`src/lib/quote.ts`), allowing only different spacing and quotation marks, and only on whole words. A pass whose
   quote is not there becomes a fail marked unproven, and a fail keeps its quote only if it is there. A refusal, a
   reply cut off at its token limit, or a request that got no answer is reported for that person and passes nothing;
   the search goes on. An error answer (a 4xx, or a 429 or 5xx still there after retries), which every person would
   hit, or a bug stops the search. The records of everyone the review can reach are read first. On Claude, before each page the spend
   ledger reserves the most its checks could cost, and settles it at the real cost before the next page, so nothing is
   paid for without a reservation. A page the budget cannot cover stops the search, which is then not saved, though the
   pages before it are paid for: leave `--check-budget` room. On Sonnet one adaptive review could pass the account's
   cap, so a run refuses it before it starts: choose `--review fixed`, or leave the Sonnet funnel out with
   `--pipeline`. Checks run 20 at a time, live search's 25: the account refuses with a 429 beyond 25 requests in
   flight, which its rate-limit headers do not show, and the check waits each one out. Each person's check is handed to the caller as soon as it is
   read, so a live search can show it.

   On DeepSeek (`hiveChecker` in `src/lib/judge-hive.ts`) the check sends the judge check's request
   ([judge-check.md](judge-check.md)): the same instructions and criteria, with the reply's json shape asked for in
   words and json mode on, since Hive documents no json schema output, thinking at high effort with up to 12,000
   thinking tokens and 16,000 output tokens. Its reply is read as Claude's is, quotes and all, and a pass whose quote
   is not in the record is a fail. All the people of a page are sent at once, paced to 4 requests a second, under
   Hive's limit of 5, and each call is reserved in the spend ledger at its most as it starts, not a page at a time, so
   a run does not refuse an adaptive review on DeepSeek up front as it does on Sonnet. Hive's client waits out a 429, a timeout or a 5xx and tries again, pausing every call while it
   does ([benchmark.md](benchmark.md#latency-and-what-a-run-stores)). Any other error answer, a refused account, the
   budget or a bug stops the search once the calls in flight are settled.
5. **Order.** The checked people who pass every must-have criterion come first, then everyone else, each in the
   funnel's order.

Each search saves what it found beside the ranking (`SearchDetail` in `src/lib/search-detail.ts`, the `detail`
column): the criteria, the people each lane found and, for each checked person, rank and each
criterion's verdict with its quote and source (profile, a note with its date, a past search with its year, or a
company's record), and where the search's time went: retrieval, reading the records and the check. The benchmark,
never the pipeline, scores how often the check agrees with the hidden facts (`criteria_truth`,
`src/lib/criteria-truth.ts`), per search and over the whole run at its end. That is not the check's accuracy alone:
a criterion the parser got wrong, or a company detail the visible record does not show, counts against it too. The
seat criteria are judged together against the jobs that meet every must-have one
(or, if none does, those that come closest, unknown where they disagree), the others by the brief's own condition of
the same kind. The same check runs through the Message Batches API at half price (`src/lib/criteria-batch.ts`); its
state is kept in `.checks/`, so a stopped job finds its batch again and pays nothing twice.
