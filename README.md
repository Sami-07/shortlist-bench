# Shortlist Bench

A test of how well search methods find the right people in an executive search firm's own records. It runs on a
synthetic firm of 20,000 people where the facts about each person are known, so every method can be scored exactly:
how many of the people who truly fit a recruiter's search it finds, how fast and at what cost. All people and
companies in it are synthetic.

**Live site: [bench.abdulsami.dev](https://bench.abdulsami.dev)**: a two-minute summary, the full results and example
searches, with who each method missed and how it was all made. Live search needs an access link.

## Scores

Averages over 30 test searches that nothing was tuned on, from one run on 17 December 2026.

- **Right people found** (recall at 100): of the people who truly fit a search, the share in its first 100 results.
  If 40 fit and 30 are in the first 100, that is 75%.
- **Right in the first 10** (precision at 10): the share of the first 10 results who fit.
- **Right people at the top** (R-precision): if 20 people fit, the share of the first 20 results who fit.

| Search method | Right people found | Right in the first 10 | Right people at the top | Time (median) | Cost per search |
| --- | --- | --- | --- | --- | --- |
| Keyword search (BM25) | 39% | 38% | 25% | 1.3 s | $0 |
| Meaning search | 51% | 36% | 29% | 0.7 s | under $0.00001 |
| Hybrid search | 54% | 41% | 29% | 1.0 s | under $0.00001 |
| Hybrid search + reranker | 54% | 60% | 42% | 2.7 s | $0.003 |
| Criteria search | 83% | 71% | 65% | 2.0 s | $0.0003 |
| Criteria search + AI check (Claude Haiku) | 88% | 93% | 85% | 64 s | $0.076 |
| Criteria search + AI check (DeepSeek) | 91% | 96% | 89% | 156 s | $0.063 |

Of the four comparisons [fixed before the run](docs/test-plan.md), two are clear, meaning the gap is very unlikely to
be chance: splitting the search into criteria beats hybrid search on right people found, and reading until people
stop fitting beats checking only the first 50 on right people at the top. Two are too close to call: whether the AI
check finds more of the right people, and whether DeepSeek checks better than Haiku. Criteria search was tuned on ten
practice searches and the other methods hardly at all, and the firm is synthetic, so these scores show how the methods
compare here, not what they would score on a real firm's data.

Of the 1,291 people the Claude Haiku AI check accepted, 286 (22%) were not right, most of them from two searches whose
sentence it read too broadly.

The docs use the code's names for the methods; [docs/pipelines.md](docs/pipelines.md) maps them to these.

## How data flows

```
pnpm generate        firm       hidden facts (the truth), the visible CRM record, the answer keys of the 40 briefs
      |
pnpm notes           notes      2 to 4 recruiter notes per person, written by a model from a plan, checked, stored
      |
pnpm embed           index      every chunk embedded with Voyage; Postgres full-text search over the same chunks
      |
search()             pipelines  Keyword, Vector, Hybrid, Hybrid + rerank, Funnel retrieval, Full funnel (Haiku, Sonnet, DeepSeek)
      |
pnpm bench           benchmark  every brief through every pipeline, scored against its answer key, saved as a run
      |
pnpm bench:publish   site       every page of the site reads the published run
```

Pipelines log in as a database role that can read the visible record and nothing else, so no pipeline can see the
hidden facts or the answer keys.

## Start here

Read these in order; each one leads to the rest.

1. `src/lib/firm.ts`: `generateFirm` makes the firm from a seed: hidden facts, the visible record and the planted
   matches and near-misses for each brief.
2. `src/lib/notes-job.ts`: `notesFor` tells one person's notes from first write to stored chunk, with the checks
   that decide whether a write is kept.
3. `src/lib/pipelines.ts`: `search()`, the one interface every pipeline shares, used by the benchmark, the examples
   and live search.
4. `src/lib/full-funnel.ts`: the full funnel. It runs the funnel's retrieval (`src/lib/funnel.ts`), then a
   model checks the top people against the brief's criteria (`src/lib/criteria-check.ts`).
5. `src/lib/bench.ts`: `runBenchmark` runs the briefs, scores each search and saves the run; `publishRun` makes it
   the one the site shows.
6. `src/lib/spend.ts`: `paidCall`, which every paid model call goes through, so no job can spend past its budget.

The pages are in `src/app`, their components in `src/components`, the command-line scripts in `scripts`, and the
shared test helpers in `src/test-helpers`. Tests sit beside the code they test.

## Setup

Requires Node 22 and pnpm 11. Every command works in PowerShell; no Unix shell is needed.

**Accounts.** You need four, plus Vercel to deploy:

| Service | What for | Free plan |
| --- | --- | --- |
| [Neon](https://neon.com) | The Postgres database, with pgvector and lakebase_text (BM25 for Keyword) | Yes: 1 GB of storage per project. The database sleeps after 5 idle minutes and wakes on the next connection in a few hundred milliseconds |
| [Voyage AI](https://www.voyageai.com) | Embeddings and the reranker | 200 million free tokens, but without a payment method only 3 requests a minute: enough for a run with `--voyage-tier free`, too few for live search |
| [Hive](https://thehive.ai) | DeepSeek V4.1 Flash, which writes and reads back the notes and is the DeepSeek full funnel's criteria check | No |
| [Anthropic](https://platform.claude.com) | Claude Haiku 5.5 and Sonnet 5.5: query parsing and the criteria check | No; credits from $5 |
| [Vercel](https://vercel.com) | Hosting the site | Yes (Hobby): functions up to 300 seconds, one region |

**Environment.** Copy `.env.example` to `.env.local` (ignored by git) and fill it in:

| Variable | Where it comes from |
| --- | --- |
| `DATABASE_URL` | Neon: Connect, with connection pooling off (the direct host), with your database password. The owner login, which reads everything. The benchmark's lock needs the direct host |
| `PIPELINE_DATABASE_URL`, `SITE_DATABASE_URL`, `LIVE_DATABASE_URL` | Leave empty: `pnpm db:logins` writes them |
| `VOYAGE_API_KEY` | Voyage dashboard > API keys |
| `DEEPSEEK_API_KEY` | A **Hive** key, not a DeepSeek one: [thehive.ai/explore?api_keys=1](https://thehive.ai/explore?api_keys=1) > Service API Keys > Create API Key, then copy the Secret Key |
| `ANTHROPIC_API_KEY` | Claude Console > API keys |

**Database.**

```powershell
pnpm install
Copy-Item .env.example .env.local   # then fill in the values above
pnpm db:migrate                     # applies the migrations in src/lib/db.ts, in order
pnpm db:logins                      # creates the pipeline, site and live search logins and writes their URLs to .env.local
pnpm check                          # tests every provider and reports each as working or failing
```

`pnpm check` never prints a key. Hive has no free endpoint for checking a key, so it makes one tiny paid call there.
It also runs a keyword search with BM25 through `PIPELINE_DATABASE_URL`, so it needs `pnpm db:logins` first, and
passes only once `pnpm generate` has stored a firm with someone for it to find.
Deploying to Vercel, with the variables the site needs, is in [docs/site.md](docs/site.md#deploying-on-vercel).

**Checks.** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build`. The tests make no network calls: the
database is an in-process Postgres (PGlite).

## Running the benchmark

Every paid command takes a budget in dollars: the most that job may spend in total, across all its runs, held in a
ledger in the database ([docs/benchmark.md](docs/benchmark.md#spend-limits)). Every command, with all its options, is
in [docs/commands.md](docs/commands.md).

**Build the data once.** Notes and embeddings are paid for once and kept; each step is safe to stop and run again.

```powershell
pnpm generate --size 20000          # the fictional firm and its answer keys
pnpm notes --all --budget D         # writes and checks every person's notes
pnpm embed --all --budget D         # embeds every chunk
```

**Run the test set in two steps.** The first runs every search live and measures its latency, the DeepSeek full
funnel's checks included. The second finishes the Haiku full funnel's review by the batch API at half price: Haiku
reads further down each ranking, and Sonnet, unless left out, checks the first 50 people of each brief. Sonnet is in
none of the test plan's comparisons.

```powershell
$pipelines = "keyword,vector,hybrid,hybrid_rerank,funnel,full_funnel_haiku,full_funnel_deepseek"
pnpm bench --plan --set test --pipeline $pipelines --without-sonnet   # what both steps should cost; spends nothing
pnpm bench --set test --pipeline $pipelines --budget D --parse-budget P --check-budget C --deepseek-budget K
pnpm bench:complete <run id> --plan --budget D --without-sonnet       # what the second step will check and cost; spends nothing
pnpm bench:complete <run id> --budget D --without-sonnet
pnpm bench:publish <run id> --findings findings.json
```

`pnpm bench --set dev` runs the 10 development briefs instead, and `--brief D7` a single one, for a cheap rehearsal.
A stopped run carries on with `pnpm bench --resume <run id>`. Only a whole test run can be published. How the
results are read was fixed before the test run, in [docs/test-plan.md](docs/test-plan.md).

## Adding a search method

1. In `src/lib/pipelines.ts`, add its name to `PIPELINE_NAMES` and its label to `PIPELINE_LABELS`. The type checker
   then points at the `switch` in `search()`, where the new case returns its ranked people.
2. Search through the `db` that `search()` is given: it is the pipeline login and reads only the `visible` schema. If
   the method needs a SQL function, add it in a new migration at the end of `migrations` in `src/lib/db.ts`, in the
   `visible` schema, granted to `bench_pipeline` as `keyword_people` is, and run `pnpm db:migrate`.
3. Send every paid call through `paidCall` in `src/lib/spend.ts`, and return each one in the result's `usage`, so its
   cost is capped and counted. Anything the method needs, such as a model client, comes in through `SearchDeps`.
4. Add a test in `src/lib/pipelines.test.ts`, describe the method on the Method page (`src/app/method/page.tsx`), and
   run it on the dev briefs: `pnpm bench --set dev --pipeline <name> --budget D`.

A run that will be published must include every pipeline in `PIPELINE_NAMES`.

## Live search and access links

Anyone can open the example searches on `/search`. To let someone run their own, make them an access link:

```powershell
pnpm keys create <label> [--daily N]   # prints the link once: https://bench.abdulsami.dev/access?key=...
pnpm keys list                         # every key, its searches today and when its link was opened
pnpm keys revoke <label>               # turns a key off for good
pnpm keys log                          # the latest searches
```

Opening the link stores the key in a cookie the page's scripts cannot read and redirects to `/search`. Only the
key's SHA-256 is stored. Each search is a `POST` to `/api/search`, which checks the key again on the server, runs the
full funnel on Haiku, checks the first 50 people it ranks and streams each stage back to the page. Show more checks
the next 50 of the same ranking with the same criteria, and counts as one of the key's searches. Live search has its
own budget, set in the database function `live.limits()` (migration `0012_live_search`): $1.50 in all and $1 a UTC
day, with a daily number of searches per key (10 by default) and at most three running at once per key. A search
starts only if the budgets can see it to its end. The details are in [docs/site.md](docs/site.md).

## Docs

- [docs/data.md](docs/data.md): the fictional firm, the briefs and answer keys, planting, and the database logins
- [docs/notes.md](docs/notes.md): how recruiter notes are planned, written, checked and stored
- [docs/pipelines.md](docs/pipelines.md): every pipeline, step by step
- [docs/benchmark.md](docs/benchmark.md): scores, latency, the two-step test run, the Results page and spend limits
- [docs/site.md](docs/site.md): the Search page, live search and deploying on Vercel
- [docs/judge-check.md](docs/judge-check.md): how often each model judges a person right against a known truth
- [docs/jev-check.md](docs/jev-check.md): Jev 1.16 on the same questions and on the test searches' people, and how to reproduce it
- [docs/commands.md](docs/commands.md): every command and its options
- [docs/providers.md](docs/providers.md): prices, limits and measurements for each provider
- [docs/tuning.md](docs/tuning.md): how the funnel and its review were tuned on the dev briefs
- [docs/test-plan.md](docs/test-plan.md): how the test run is read, fixed before it ran
