# The site

The Home, Results, Search, Misses and Method pages, live search with access links, and how the site is deployed.

## Pages and words

The menu holds Home (`/`), Results (`/results`) and Search (`/search`). Home is a two-minute summary of the published
run; its "What we found" points are built from the run's numbers, not from the findings' words. The Misses page
(`/misses`, "Who was missed") and the Method page (`/method`, "How this was made") are linked from the foot of the
Results page and from text that points to them. Every page is written for a reader with no context: pipelines,
scores and stages go by plain names, mapped to the code's names in [pipelines.md](pipelines.md). Miss reasons saved
by `pnpm bench:misses` before this keep the wording they were saved with until they are saved again.

## Method page

`/method` is fixed text, plus two parts read through `bench_site` (`src/lib/method.ts`): how often each full funnel's
criteria check agrees with the hidden facts on the first 50 people of each scored brief, and the LLM evals in full. If
that read fails, the page says so and shows the rest.

## LLM evals

The judge check ([judge-check.md](judge-check.md)) is shown as the project's LLM evals, under "Which AI model reads a
record best? (LLM evals)", drawn from `bench.judge_check` for every stored model (`src/components/llm-evals.tsx`) and
left out when none is stored. The Results page has the short version, after the wrongly accepted people, headed "Which AI
model reads best? (LLM evals)": first how many test sentences each full funnel read into exactly the right
requirements, when the run saved it ([benchmark.md](benchmark.md)), then what the 474 questions are, a table of each model's thinking level, right answers, wrong yeses, wrong noes and people accepted
though they miss one requirement, most right first, then which model got the most right and what the stored sign tests
say against it (a p-value under 0.05 counts as more right), three sentences on Jev's set-up and limit when it is stored,
and which model cost the most without doing better. The Method page has the ranges, each model's full setting, how it ran,
Jev's set-up in full, every pair's sign test and the stored meaning and caveats. The Results page ends with "What to improve next", fixed text listing untested
ideas, none of them in the scores. It keeps to what a visitor needs and links to these docs for
the full detail.

## Search page

`/search` shows example searches anyone can open, with no access link. Each was run ahead of time
through the full funnel on Haiku, and only that pipeline, and stored whole in `bench.example`, one JSON row per
example (`StoredExample` in `src/lib/examples.ts`): the sentence, the search's criteria and the criteria check's
result for each person (`SearchDetail`), the first 20 people of the final ranking with their names, headlines and
whole visible records, the search's time, every paid call with its model and cost, and when and from which commit it
was made. The site's login reads only the `bench` schema, so the example has to hold everything the page shows. It
never holds hidden facts: records are read through the pipeline login, which cannot read them, exactly as the criteria
check read them (`readRecords` in `src/lib/visible-record.ts`), and the brief's rule and answer key are left out. The
visible record does not name the recruiter who wrote a note, so the page does not either.

`pnpm examples --budget D` makes them from D1, D3, D5, D7, D8 and D9, one dev brief from each family. It refuses a
working tree with uncommitted changes, runs one untimed search first as the benchmark does, then each brief through
the shared `search()`, and prints each example's cost, the running total and the projected total. Every paid call
goes through the spend ledger as job `examples`, so `D` caps the whole command across all its runs. The new set
replaces the stored one in one transaction, and only if every search succeeded and no person's check failed with an
error; a refusal or a reply cut off at its token limit is kept and shown. Measured on the ledger's earlier Haiku
checks (about $0.0005 a person), parses ($0.0003) and reranks ($0.0014 to $0.002), six examples of up to 50 checked
people each cost about $0.16, and under $0.25 at the dearest tenth of checks.

The page shows the criteria as chips, must-haves apart from preferences, then how many people were sent to the
check, how many it could not check and how many meet every must-have, or that the search has none. Each person is one
row: rank, name, headline and a mark per criterion, read out with the criterion and its verdict to screen readers. A
row opens, the first one already open, to each criterion's verdict and quote, labelled by where code found it: the
profile, a note and its date, a past search and its year, or the CRM's record of a company. A quote the record does
not hold is never shown as evidence, and a fail with no quote says only that the check quoted nothing. People the
check could not read are shown with the reason. Below the verdicts is the whole record, with each found quote marked
in the part the check found it in (`partId`). The time is shown with what it leaves out, as on the Results page. The
search box is shown but disabled, with a line saying live search needs an invite link, unless the visitor has opened an
access link (below). The components in
`src/components/search-result.tsx` draw a result from its data alone and, besides types, import only modules that
import nothing (`src/lib/quote.ts`, `src/lib/format.ts`), so they can also be drawn in the browser. A row can be drawn
before the check has answered about its person.

## Live search

An access link, `/access?key=...` from `pnpm keys create`, unlocks the search box with one click.
The route (`src/app/access/route.ts`) checks the key in the database, records when the link was first and last opened,
keeps the key in a cookie the page's scripts cannot read (`__Host-live-key`: Secure, HttpOnly, SameSite=Lax, 90 days)
and redirects to `/search`, so the key leaves the address bar. A key that is unknown or revoked gets the same line,
"This link does not work. Ask the sender for a new one.", so the two cannot be told apart. Without a working key the
page is exactly as above. The key does reach the host's request log, as the link is a `GET`; only the owner reads
that log, and one click is needed, so this is accepted.

A search is a `POST` to `/api/search` with the query as JSON. The cookie only decides which box the page draws: every
search checks the key again on the server. In one database step (`live.start_search`), before anything is spent, it
refuses a revoked or unknown key, a key that has run its own daily number of searches (from `pnpm keys create`,
counted from midnight UTC) or has three running, and a search that live search's budgets cannot see to its end (below),
and otherwise logs the search: key label, query and time. Each refusal has its own sentence, in `REFUSALS` in
`src/lib/live-search.ts`; only the one for the total being used up promises nothing for later. A refusal adds no
search: it is counted in one row per key, UTC day and reason (`live.refusal`), so a holder who keeps trying adds no
rows. A query must be 1 to 300 characters of plain text on one line. It reaches the model only as quoted text to be
read into criteria, and code checks every criterion against fixed fields and values.

The search then runs the full funnel on Haiku with the examples' settings (`src/lib/live-search.ts`) and streams its
stages to the page as lines of JSON: the criteria, the people sent to the criteria check, each person's check as it
ends, then the final ranking with its time and cost. The rows keep the order they were sent in while checks arrive,
then take the final order with one notice; a row the visitor has open is kept where it is on screen. A plain streamed response is the simplest transport a Vercel function offers for this; the route sets
`maxDuration` to 150 seconds, inside the Hobby plan's 300. When the visitor leaves, or 90 seconds pass, the search
reserves no new paid call and starts no new check. A visitor who leaves is recorded at once (`live.leave_search`), so the search stops counting
as running while its calls in flight finish; `vercel.json` turns on request cancellation for the route so Vercel
reports a closed connection straight away, and `after()` keeps the function alive until the search is logged. Its end
is logged with its outcome (`done`, `left`, `unreadable`, `failed`, `budget` or `timed_out`), its latency as the
benchmark measures it (the figure the page shows), how long the visitor waited and what it counts in the spend ledger.
Only `done`, `left` and `unreadable` count toward the key's daily number: a search that fails on the site's side does
not. Nothing else about the visitor, such as an IP address, is stored. Errors reach the page as plain sentences, never
a provider's words, and the host's log gets only the search's id and the kind of error, never the query or a
provider's reply. The page says that searches are logged.

When the Langfuse keys are set, each search and each Show more page is also sent to Langfuse as a trace: the query,
every model call's request and reply, and their tokens and cost, with nothing about the visitor
([providers.md](providers.md), Langfuse). The route sends it after the search is logged, in the same `after()`.
Without the keys nothing is sent.

The funnel ranks up to 1,000 people and a search checks the first 50, so **Show more** goes on down the same ranking.
When a search ends done, it keeps its criteria and the funnel's whole order in `live.ranking` (migration
`0020_show_more`), with how many of it the search checked and how many have been checked since. The order comes from
the final ranking: those who pass come first, and all of them were checked, so everyone after the checked people keeps
the funnel's order. Above the list the page says how many of the people found were sent to the check, how many got no
answer and how many meet every must-have; the button is below the list, where the new people appear, and says that a
click checks the next 50 and uses one of the link's searches for today.

Each click is a `POST` to `/api/search` with the search's id and how many of its people the page shows. In one
database step (`live.start_page`) the server refuses a key that does not work; a search that is not the key's own or
did not end done, or a number below the search's own or above those checked so far, all in the same words; a ranking
with nobody left; and a search with a page still running, even one whose visitor left while its calls finish, so two
clicks at once or a request sent twice start one page. It then starts the page through `live.start_search`, with the
search's query, so a page meets every limit a search meets and is logged as one in `live.search`, with the search it
continues. The page starts after the people the browser shows, so a page that ended on the server but never reached
the browser is checked again, at the cost of one more of the link's searches, and nobody else is checked twice. The
page reads the next 50 people's visible records, checks them with the criteria kept, not read again, and streams them
as a search does: they appear below the list, fill in as their checks end, then those who pass join the passing group
and the rest follow, each in the ranking's order. Rows the visitor opened stay open.

Only a page that ends done moves the ranking on (`live.finish_search`). A page where not one check got an answer, as
when the service cannot be reached, fails and does not count; one where only some got none is done. After a failure the
list is as it was and Show more checks the same people again. A page counts toward the link's searches for the day as
a search does: the simplest honest rule, as a page costs about what a search's check costs. Once the last 40 people the
check answered for all miss a must-have, the benchmark's stopping rule (`reviewDone` with `REVIEWS.adaptive`, in
`src/lib/review-rule.ts`, which the page's script uses too), the page says more matches are unlikely but still offers
Show more. At the end of the ranking the button goes and the page says everyone found has been checked. After a
refusal that trying again cannot change (a link or a search that no longer works, or a request the site cannot read)
the button goes too.

Live search spends as its own ledger job, `live-search`, so visitors cannot spend the benchmark's budget. Its limits
are set in one place, the database function `live.limits()` in migration `0012_live_search`: $1.50 in all, $1 per UTC
day, three searches at once per key, and $0.30 as the most one search can hold in the ledger while it runs. A search
costs about $0.03, but it reserves the most each call could cost before making it, about $0.30 for the criteria check
of 50 people and the parse. A search starts only if the budgets, and Anthropic's $15 cap, have room for
that and for every search still running, so nobody sees half a search and then a budget refusal. A page of Show more
reserves the most its 50 checks could cost, about $0.28 by the most one check reserved in December 2026, and starts
only under the same rule. With the default of 10 searches a day per key, one key spends about $0.30 a day, and the
$1 day allows about 30 searches across keys.

The website searches through `bench_pipeline`, like every pipeline, and does everything else through `bench_live`,
which can read no table: it can only open a link (`live.open_link`), read a key's daily number
(`live.link_daily_limit`), start, leave and finish a logged search (`live.start_search`, `live.leave_search`,
`live.finish_search`), keep a running search's ranking and start a page of it (`live.keep_ranking`, and
`live.start_page`, which returns a ranking only to the key that ran its search), and reserve and settle spend through
`live.reserve_spend` and `live.settle_spend`. Those fix the job to `live-search`, check the amount, hold it to
`live.limits()` and settle only live search's own open reservations. Even with its password nobody could list keys,
read the log, spend under another job or change a cost the ledger has settled.

## Deploying on Vercel

`vercel.json` runs functions in Frankfurt (`fra1`), next to the Neon database in `eu-central-1`. The site needs one
environment variable:

- `SITE_DATABASE_URL`: the value from `.env.local`, with `-pooler` added to the first part of the host
  (`ep-<name>-<id>` becomes `ep-<name>-<id>-pooler`), so it uses Neon's pooled host, PgBouncer in transaction mode.
  The site keeps at most three connections per instance, closes idle ones after five seconds, and uses no named
  prepared statements or session state.

Live search needs four more, each from `.env.local`, the two database URLs again with `-pooler` in the host:

- `PIPELINE_DATABASE_URL` and `LIVE_DATABASE_URL`, for searching and for keys, the log and the ledger.
- `ANTHROPIC_API_KEY` and `VOYAGE_API_KEY`. They stay on the server: only the route handler reads them.

Tracing is optional: `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` switch it on, `LANGFUSE_BASE_URL` is the region's address, and
`LANGFUSE_TRACING_ENVIRONMENT` names the environment its traces are filed under.

Live search assumes the Voyage account has a payment method (Tier 1): without one, Voyage allows 3 requests a minute,
too few for visitors searching at the same time. The site never needs `DATABASE_URL` or `DEEPSEEK_API_KEY`.

Neon's free plan suspends the database after 5 idle minutes, and the next connection wakes it in a few hundred
milliseconds, so the first visitor after a quiet spell waits that much longer and nothing needs to keep it awake.
