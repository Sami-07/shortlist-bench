# The fictional firm

How the firm, its briefs and their answer keys are made, and who can read what.

## Two layers of data

The generator first creates the *hidden facts*. For each person: every seat they have held
(function, level, company, start and end year), where they live and which cities they would move to, how open they are
to a move, the pay they expect, the seat they want next, and their candidacies in the firm's 300 past searches, each
with the stage it reached and, if not placed, why. For each company: industry, funding stage, ownership, revenue,
headcount and headquarters. From those it writes the *visible record*, what a CRM would hold: names, headlines,
locations, work-history rows, company records and one short line per past-search candidacy, with deliberate mess.
About half of all titles are written in another form ("Head of Engineering", "VP, Eng", "Eng Director"), about 15% of
profiles are stale and miss the person's newest seat (34% of people whose newest seat began in 2024 or later, and 3%
of others with more than one seat), and the company record lacks the funding stage for about a fifth
of companies that have one, the ownership for a tenth and the revenue for a quarter. Every title names exactly one
level; "Head of" always means VP.

## Reproducible from a seed

Every random choice draws from its own stream, keyed by the seed, the person or company,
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

## Briefs and answer keys

There are 40 briefs, drafted with an LLM and reviewed by the owner: 30 for testing and 10
for development, in six families (a past seat in a time window, a current seat plus what the person wants, past
searches, the current seat only, a leader at a kind of company, and company details plus history). Each is a
recruiter's sentence plus a typed rule over hidden facts, in `src/lib/briefs.ts`. The answer key is exactly the people
the rule selects, and nothing else. A time window means overlap: a seat from 2021 to 2024 matches "between 2019 and
2022", as does one ending in 2019, and a current seat runs to 2026. A past-seat brief also counts someone who still
holds that seat. "VP" means VP exactly, not SVP; "Leader" means VP, SVP or C-level and "Head of" VP or SVP. People
"from" a kind of company are those whose current employer is that kind. A company has one funding stage and one owner
for all time, so "a Series B fintech in 2019" is a fintech that is Series B in the data. Company conditions
use the company's true details, even where the visible record lacks them. Reaching a search stage counts that stage
or any later one, and "not placed" means not placed in that same search. Pay and size bands in the data line up with
the brief's edges, so "under $300k" is a whole number of bands. A second matcher, written only from each brief's
approved wording, matched all 40 answer keys person by person.

## Planting

About one person in eleven is planted for one brief, picked evenly over ids: 40% become a match, the
rest a near-miss that breaks exactly one of the brief's conditions by one step (the wrong years, the next level, a
different function, industry or funding stage, the wrong relocation city, one stage short in a past search, and so
on). A planted person is drawn again and again exactly as anyone else is drawn, with the same career shapes, industry
moves, pay and relocation habits, until one draw is the match or near-miss wanted; only the relocation city a brief
names is set. If no draw fits, the person stays as they naturally were. Placed people are never planted. Planting only
shapes the data; membership of the answer key is still decided by running the rule. At the full size of 20,000 people
every brief has an answer key of 12 to 78 people and at least 16 planted near-misses (`pnpm generate` prints both for
each brief).

## Pipelines cannot read the hidden facts

The database enforces it. Hidden facts live in the `hidden` schema, the
visible record in `visible`, and stored runs in `bench`. There are four logins:

| Login | Used by | Can read |
| --- | --- | --- |
| the owner, `neondb_owner` (`DATABASE_URL`) | the generator, the answer-key builder, the harness and the scorer | everything |
| `bench_pipeline` (`PIPELINE_DATABASE_URL`) | every pipeline | the visible record only |
| `bench_site` (`SITE_DATABASE_URL`) | the website | stored runs only |
| `bench_live` (`LIVE_DATABASE_URL`) | the website's live search | no table at all; it can only call live search's and the spend ledger's functions |

A pipeline that tried to read hidden facts or answer keys would get a permission error from Postgres, and a test proves
it. The cost is one more password per login, which `pnpm db:logins` generates and stores in `.env.local`. Supabase, the
project's first database, also served the `public` schema through its Data API to the `anon` and `authenticated`
roles; a migration revokes their access to everything this project creates there, and the other schemas are never
granted to them. Neon has no such roles, so on Neon that part of the migration does nothing.
