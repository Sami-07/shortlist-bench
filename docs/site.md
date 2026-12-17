# The site

The Results, Method, Misses and Search pages, live search with access links, and how the site is deployed.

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

Live search spends as its own ledger job, `live-search`, so visitors cannot spend the benchmark's budget. Its limits
are set in one place, the database function `live.limits()` in migration `0012_live_search`: $1.50 in all, $1 per UTC
day, three searches at once per key, and $0.30 as the most one search can hold in the ledger while it runs. A search
costs about $0.03, but it reserves the most each call could cost before making it, about $0.30 for the criteria check
of 50 people and the parse. A search starts only if the budgets, and Anthropic's $15 cap, have room for
that and for every search still running, so nobody sees half a search and then a budget refusal. With the default of
10 searches a day per key, one key spends about $0.30 a day, and the $1 day allows about 30 searches across keys.

The website searches through `bench_pipeline`, like every pipeline, and does everything else through `bench_live`,
which can read no table: it can only open a link (`live.open_link`), read a key's daily number
(`live.link_daily_limit`), start, leave and finish a logged search (`live.start_search`, `live.leave_search`,
`live.finish_search`), and reserve and settle spend through `live.reserve_spend` and `live.settle_spend`. Those fix
the job to `live-search`, check the amount, hold it to `live.limits()` and settle only live search's own open
reservations. Even with its password nobody could list keys, read the log, spend under another job or change a cost
the ledger has settled.

## Deploying on Vercel

`vercel.json` runs functions in Frankfurt (`fra1`), next to the Supabase database in `eu-central-1`. The site needs one
environment variable:

- `SITE_DATABASE_URL`: the value from `.env.local`, with the port changed from `5432` to `6543`, so it uses Supabase's
  transaction pooler. The site keeps at most three connections per instance, closes idle ones after five seconds, and
  uses no named prepared statements or session state.

Live search needs four more, each from `.env.local`, the two database URLs again with port `6543`:

- `PIPELINE_DATABASE_URL` and `LIVE_DATABASE_URL`, for searching and for keys, the log and the ledger.
- `ANTHROPIC_API_KEY` and `VOYAGE_API_KEY`. They stay on the server: only the route handler reads them.

Live search assumes the Voyage account has a payment method (Tier 1): without one, Voyage allows 3 requests a minute,
too few for visitors searching at the same time. The site never needs `DATABASE_URL` or `DEEPSEEK_API_KEY`.

## Keeping the database awake

Supabase pauses a free project that has too little database activity over a week, and a paused project leaves the
site dead for whoever opens a link ([Supabase's docs](https://supabase.com/docs/guides/platform/free-project-pausing)).
A Vercel cron job (`crons` in `vercel.json`) calls `/api/keep-awake` once a day, the most often Vercel's free plan
allows, at some point between 06:00 and 06:59 UTC. The route (`src/app/api/keep-awake/route.ts`) reads one row of
`bench.run` through the site's login and returns. Vercel sends the `CRON_SECRET` environment variable as a bearer token,
and the route refuses any request without it, so nobody else can call it
([Vercel's docs](https://vercel.com/docs/cron-jobs/manage-cron-jobs#securing-cron-jobs)). Set `CRON_SECRET` on Vercel
to a random string of 16 or more letters and digits; it is not needed locally. Cron jobs run only on the production
deployment. Supabase says a few requests a day are typically enough; this job is one, and every page view adds more.
