# Shortlist Bench

A benchmark for searching an executive search firm's own candidate database, built on a fictional firm where the
right answer to every search is known. All people and companies in it are fictional.

## Setup

Requires Node 22 and pnpm 11. Every command below works in PowerShell; no Unix shell is needed.

```powershell
pnpm install
Copy-Item .env.example .env.local   # then fill in the four values
pnpm db:migrate                     # brings the database schema up to date
pnpm db:logins                      # creates the pipeline and site logins and writes their URLs to .env.local
pnpm check                          # tests every provider and reports each as working or failing
pnpm generate --size 200            # writes a fictional firm of 200 people and its answer keys
pnpm bench                          # runs every brief through every pipeline and saves a scored run
pnpm bench:publish <run id>         # makes that run the one the site shows
```

`.env.local` is ignored by git. `pnpm check` never prints a key.

`DEEPSEEK_API_KEY` holds a **Hive** key, not a DeepSeek one: the notes model, DeepSeek V4.1 Flash, is served by Hive
(thehive.ai, now branded Deploy). Create the key at
[thehive.ai/explore?api_keys=1](https://thehive.ai/explore?api_keys=1) under Service API Keys, then Create API Key, and
copy the Secret Key. Hive has no free endpoint for checking a key, so `pnpm check` makes one tiny paid call to it.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Runs the site locally |
| `pnpm build` | Builds the site |
| `pnpm typecheck` | Type-checks everything |
| `pnpm lint` | Lints everything |
| `pnpm test` | Runs the tests. They make no network calls: the database is an in-process Postgres (PGlite) |
| `pnpm check` | Checks Supabase, Voyage AI, Hive (DeepSeek V4.1 Flash) and the Anthropic API with the keys in `.env.local` |
| `pnpm db:migrate` | Brings the database schema up to date |
| `pnpm db:logins` | Gives the `bench_pipeline` and `bench_site` roles a login with a random password and writes `PIPELINE_DATABASE_URL` and `SITE_DATABASE_URL` to `.env.local`, without printing them. A login whose variable is already set is only checked |
| `pnpm generate --size N [--seed S]` | Replaces the fictional firm in the database with N people from seed S (default 1), and stores each brief's answer key |
| `pnpm bench` | Runs every brief through every pipeline, scores each against its answer key and saves the run with its settings, results, latency and cost |
| `pnpm bench:publish <run id>` | Makes a finished run the published run, the only one the Results page shows |

## Spend limits

Every paid call goes through one function, `paidCall` in `src/lib/spend.ts`, which writes to a `spend` table in the
database:

1. Before the call, it reserves the most the call could cost. If that would take the job past its own budget, or the
   provider past its total cap, it stops with an error and the call is never made.
2. After the call, it replaces the reservation with the actual cost from the provider's reported token usage and
   prints the job's running total.

The caps are $15 in total for Anthropic and $30 in total for DeepSeek V4.1 Flash on Hive (recorded in the ledger
under the provider name `deepseek`). Because the ledger lives in the database, the
totals hold across separate processes, reruns and machines, including the deployed site. A call that fails part way
stays counted at its maximum, because the provider may have billed it. Prices and their sources are in
[docs/providers.md](docs/providers.md), which also lists the limits to set on each provider's side.

## How the benchmark works

**Two layers of data.** The generator first creates the *hidden facts*: every seat each person has held (function,
level, company, start and end year) and each company's true industry and funding stage. From those it writes the
*visible record*, what a CRM would hold: names, headlines, work-history rows and company records, with deliberate mess.
Titles are written in many forms ("VP Engineering", "Head of Engineering", "VP, Eng"), and about a fifth of companies
have no funding stage in the visible record.

**Pipelines cannot read the hidden facts, and the database enforces it.** Hidden facts live in the `hidden` schema, the
visible record in `visible`, and stored runs in `bench`. There are three logins:

| Login | Used by | Can read |
| --- | --- | --- |
| `postgres` (`DATABASE_URL`) | the generator, the answer-key builder, the harness and the scorer | everything |
| `bench_pipeline` (`PIPELINE_DATABASE_URL`) | every pipeline | the visible record only |
| `bench_site` (`SITE_DATABASE_URL`) | the website | stored runs only |

A pipeline that tried to read hidden facts or answer keys would get a permission error from Postgres, and a test proves
it. The cost is one more password per login, which `pnpm db:logins` generates and stores in `.env.local`. Supabase also
serves the `public` schema through its Data API to the `anon` and `authenticated` roles; a migration revokes their
access to everything this project creates there, and the other schemas are never granted to them.

**Reproducible from a seed.** Every random choice draws from its own stream, keyed by the seed, the person or company,
and the purpose (for example person 17's job titles). So person N is the same at every firm size, and adding a new kind
of fact later does not change the facts already drawn. Companies are a fixed universe of 3,000 at every size. The
firm's "today" is fixed at 2026. Company names are made from two word lists and checked against a list of well-known
real companies.

**Briefs and answer keys.** A brief is a recruiter's sentence plus a typed rule over hidden facts, in
`src/lib/briefs.ts`. The answer key is exactly the people the rule selects, and nothing else. A time window means
overlap: a seat from 2021 to 2024 matches "between 2019 and 2022", and a current seat runs to 2026. Company conditions
use the company's true details, even where the visible record lacks them; each company has one funding stage, so "a
Series B fintech" is a fintech whose stage is Series B.

**Planting.** A quarter of people get one seat built from a brief's rule: either a true match, the right seat in the
wrong years, or the right company type in another function. Planting only shapes the data; membership of the answer
key is still decided by running the rule. At 200 people, brief T1 has an answer key of 18, with 17 people who held the
right seat in the wrong years and 22 at the right kind of company in another function.

**Keyword pipeline (the legacy baseline).** Postgres full-text search over chunks: for now one profile chunk per
person, holding a context line, the headline and the whole visible work history with each company's visible industry
and stage. A full recruiter sentence is reduced to its stemmed words joined with OR, because requiring every word would
match almost nobody; `ts_rank` then ranks people who match more of the words, more often, first. A person scores their
best chunk plus 10% for each other matching chunk. The full-text index is on an expression, so the text is stored once.

**Pipeline interface.** Every pipeline is called through `search()` in `src/lib/pipelines.ts`: a pipeline name, a query
and a limit in; ranked people, latency and usage out.

**Scores.** Recall in the top 100 is the share of the answer key in a pipeline's top 100. Precision in the top 10 and
top 30 is the share of those places held by answer-key people; a shorter list counts its empty places as misses.
Latency is end to end on the machine running the benchmark, after the connection is open. A run stores its settings
(code commit, firm seed and size, briefs, pipelines), every brief's scores, latency, cost and ranking. Only a finished
run can be published, and the database allows at most one published run.

**Results page.** It reads the published run on every request through the `bench_site` login, so a newly published run
appears without a redeploy, and the build never needs the database. It says how many people and briefs the run covers.

## Deploying on Vercel

`vercel.json` runs functions in Frankfurt (`fra1`), next to the Supabase database in `eu-central-1`. The site needs one
environment variable:

- `SITE_DATABASE_URL`: the value from `.env.local`, with the port changed from `5432` to `6543`, so it uses Supabase's
  transaction pooler. The site keeps at most three connections per instance, closes idle ones after five seconds, and
  uses no named prepared statements or session state.

The site does not need `DATABASE_URL`, `PIPELINE_DATABASE_URL` or any provider key.
