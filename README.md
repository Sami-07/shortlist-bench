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

**Two layers of data.** The generator first creates the *hidden facts*. For each person: every seat they have held
(function, level, company, start and end year), where they live and which cities they would move to, how open they are
to a move, the pay they expect, the seat they want next, and their candidacies in the firm's 300 past searches, each
with the stage it reached and, if not placed, why. For each company: industry, funding stage, ownership, revenue,
headcount and headquarters. From those it writes the *visible record*, what a CRM would hold: names, headlines,
locations, work-history rows, company records and one short line per past-search candidacy, with deliberate mess.
About half of all titles are written in another form ("Head of Engineering", "VP, Eng", "Eng Director"), about 15% of
profiles are stale and miss the person's newest seat, and the company record lacks the funding stage for about a fifth
of companies that have one, the ownership for a tenth and the revenue for a quarter. Every title names exactly one
level; "Head of" always means VP.

**Notes are planned before they are written.** Each person has 2 to 4 recruiter notes or call summaries, and the hidden
facts store which facts each will carry and when it was written: recent notes carry availability, pay, the seat wanted
next, relocation, the newest seat when the profile is stale with the new employer's missing details in that same
note, and the current employer's details the CRM lacks; older notes carry a past seat, with that employer's missing
funding stage or ownership, or a candidacy from their year. Only company details some brief tests are given. No note carries a fact from after its date. Between them, the visible record
and the planned notes give evidence for every hidden fact a brief can test, and a test reads every person's facts back
from them to prove it.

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
firm's "today" is fixed at 2026. People are generated in id order over the full firm of 20,000 whatever size is
asked for, and a smaller firm is its first people, so the generator refuses a size above 20,000. Each company has room
for a fixed number of people at each level of each function, by its head count, and never more than one C-level per
function at a time. Careers mostly move up one level at a time, nobody holds one level for more than seven years, and
few recorded careers begin at C-level. Expected pay follows level, city and company size: Europe pays well below San
Francisco and New York. Each past search contacted 8 to 16 people and narrowed at every stage to 2 to 4 finalists, the
placed person among them. Every company has its own invented first word ("Kestrelmead Labs"), checked against a list
of well-known real companies, and no full name of a well-known real person is used.

**Briefs and answer keys.** There are 40 briefs, drafted with an LLM and reviewed by the owner: 30 for testing and 10
for development, in six families (a past seat in a time window, a current seat plus what the person wants, past
searches, the current seat only, a leader at a kind of company, and company details plus history). Each is a
recruiter's sentence plus a typed rule over hidden facts, in `src/lib/briefs.ts`. The answer key is exactly the people
the rule selects, and nothing else. A time window means overlap: a seat from 2021 to 2024 matches "between 2019 and
2022", and a current seat runs to 2026. "Leader" means VP, SVP or C-level and "Head of" VP or SVP. Company conditions
use the company's true details, even where the visible record lacks them. Reaching a search stage counts that stage
or any later one, and "not placed" means not placed in that same search. Pay and size bands in the data line up with
the brief's edges, so "under $300k" is a whole number of bands.

**Planting.** About one person in eleven is planted for one brief, picked evenly over ids: 40% become a match, the
rest a near-miss that breaks exactly one of the brief's conditions by one step (the wrong years, the next level, a
different function, industry or funding stage, the wrong relocation city, one stage short in a past search, and so
on). A planted person is drawn again and again exactly as anyone else is drawn, with the same career shapes, industry
moves, pay and relocation habits, until one draw is the match or near-miss wanted; only the relocation city a brief
names is set. If no draw fits, the person stays as they naturally were. Placed people are never planted. Planting only
shapes the data; membership of the answer key is still decided by running the rule. At the full size of 20,000 people
every brief has an answer key of 12 to 78 people and at least 16 planted near-misses (`pnpm generate` prints both for
each brief).

**Keyword pipeline (the legacy baseline).** Postgres full-text search over chunks: for now one profile chunk per
person, holding a context line, the headline, the location and the whole visible work history with each company's
visible details, plus one chunk per past-search line. A full recruiter sentence is reduced to its stemmed words joined with OR, because requiring every word would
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
