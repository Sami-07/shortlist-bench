# Shortlist Bench

A benchmark for searching an executive search firm's own candidate database, built on a fictional firm where the
right answer to every search is known. All people and companies in it are fictional.

## Setup

Requires Node 22 and pnpm 11. Every command below works in PowerShell; no Unix shell is needed.

```powershell
pnpm install
Copy-Item .env.example .env.local   # then fill in the four values
pnpm db:migrate                     # brings the database schema up to date
pnpm db:logins                      # creates the pipeline, site and live search logins and writes their URLs to .env.local
pnpm check                          # tests every provider and reports each as working or failing
pnpm generate --size 200            # writes a fictional firm of 200 people and its answer keys
pnpm embed --sample --budget 0.05   # embeds the sample's chunks with Voyage
pnpm bench --budget 0.10            # runs every brief through every pipeline and saves a scored run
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
| `pnpm db:logins` | Gives the `bench_pipeline`, `bench_site` and `bench_live` roles a login with a random password and writes `PIPELINE_DATABASE_URL`, `SITE_DATABASE_URL` and `LIVE_DATABASE_URL` to `.env.local`, without printing them. A login whose variable is already set is only checked. Each must be refused hidden facts and access keys |
| `pnpm generate --size N [--seed S]` | Replaces the fictional firm in the database with N people from seed S (default 1), and stores each brief's answer key |
| `pnpm notes (--sample \| --all \| --people 3,5,8) --budget D [--rewrite] [--failed]` | Writes the planned recruiter notes with DeepSeek V4.1 Flash on Hive, checks each person's notes with a word scan and a blind reading by the same model, writes again any that fail, and stores them as chunks. `D` is the most the notes job may spend in total. `--failed` gives the chosen people who used up their latest round of ten writes one more round (see below). Safe to stop and run again (see below) |
| `pnpm notes:eval --budget D [--haiku]` | Measures how many known errors the blind reading and the word scan catch, and how many right notes they reject, on a fixed set of notes. `D` is the most this job may spend in total. With `--haiku` it measures the Haiku spot check instead, on the notes with a wrong, lost or added fact and the right ones, and `D` is the most the spot check may spend in total |
| `pnpm notes:check (--sample \| --people 3,5,8) --budget D --spot N --out page.html [--picks picks.json]` | Checks stored notes with the word scan and, on a fixed random N of them, the Haiku spot check, reports how often people were written again and why, measures tokens and cost, and writes a page for reading them |
| `pnpm notes:check --all --budget D --spot N --out flagged.txt` | Checks every stored note with the word scan and a fixed random N of them with the Haiku spot check, prints how many people have all their planned notes, the scan's findings and the share the spot check flags, and lists every flagged note with its facts and the reason in `flagged.txt`. Counts no tokens and draws no page |
| `pnpm notes:evidence` | Prints every person in a dev or test answer key, and tested fact, that their finished visible record does not support. Free: no model calls |
| `pnpm embed (--sample \| --all \| --people 3,5,8) --budget D [--voyage-tier free\|1]` | Embeds with Voyage every chunk text of those people that has no embedding yet, after printing the projected tokens, cost and time. `D` is the most the embed job may spend in total, at list price. Safe to stop and run again. With `--all`, once every text is embedded, it deletes the embeddings of texts no chunk holds any more, which Vector would still score |
| `pnpm bench [--set dev\|test] [--family N] [--brief ID] [--pipeline keyword,vector,hybrid,hybrid_rerank,funnel,full_funnel_haiku,full_funnel_sonnet] [--sample] [--review fixed\|adaptive] [--budget D] [--parse-budget P] [--check-budget C] [--voyage-tier free\|1]` | Runs the chosen briefs (default all) through the chosen pipelines (default all), scores each against its answer key and saves the run with its settings, results, latency, token usage and cost. `--brief D7` runs that one brief, for a rehearsal that costs as little as it can. `--sample` searches only the 200 people of the notes sample. `--review` sets how the full funnels' check reads each ranking: `adaptive` (the default) or `fixed` (see step 4 below); a resumed run keeps the review it started with. `D`, the most the bench may spend in total, is needed when a pipeline calls Voyage. `P`, the most the funnels' query parsing may spend on Anthropic in total (ledger job `funnel-parse`), is needed for a funnel. `C`, the most the full funnels' criteria checks may spend on Anthropic in total (ledger job `criteria-check`), is needed for a full funnel. A test run refuses, before spending anything, `full_funnel_sonnet` with adaptive review: `pnpm bench:complete` adds it by batch |
| `pnpm bench --plan [--set dev\|test] [--family N] [--brief ID] [--pipeline ...] [--review fixed\|adaptive] [--depth 300\|500]` | Prints, in totals only, what that run and `pnpm bench:complete` after it should cost and the most they could, from the searches and checks stored before: Voyage, parsing, the checks, the sweep and Sonnet, the room left under Anthropic's cap, whether step two fits after step one, and whether every brief's answer key holds 100 people or fewer. Spends nothing |
| `pnpm bench --resume <run id> [--budget D] [--parse-budget P] [--check-budget C] [--voyage-tier free\|1]` | Carries on a run that stopped part way: it keeps the results the run saved and runs only the searches it has none for. It refuses unless the working tree is clean and at the commit the run started from, the funnel's settings are the code's, and the chunks and embeddings are the ones the run started with, so every result in a run comes from the same code and data. It records in the run's settings when it was carried on |
| `pnpm tsx scripts/criteria-sample.ts --job NAME --budget D (--briefs D3,D7 --voyage-budget V --parse-budget P \| --from NAME [--people N \| --only 12,40]) [--model haiku\|sonnet] [--effort E] [--thinking adaptive\|between_tools] [--max-tokens N] [--batch]` | Measures the criteria check on dev briefs only, apart from any run: agreement with the hidden facts per criterion field and on passing every must-have, tokens with cache reads and writes, cost and latency split into retrieval, reading records and the check. `--from` checks again the people an earlier sample checked, with other settings, live or by batch. Saves each sample in `.checks/` after every brief |
| `pnpm bench:complete <run id> --budget D [--depth 300\|500] [--plan]` | Finishes a test run by the batch API at half price: Haiku checks past where adaptive review stopped, Sonnet checks of the first 50 people of each brief, and the recall by review depth from them. `--plan` prints what it would cost and spends nothing. `D` is the most completing this run may spend in total, over every try (ledger job `bench-complete-<run id>`). Safe to stop and run again (see "A test run in two steps") |
| `pnpm bench:publish <run id> [--findings file.json]` | Makes a finished run the published run, the only one the Results page shows, writing the findings in the file on it. It refuses anything but a whole test run: a dev brief, a sample of the firm, a missing brief or pipeline, or adaptive review that `pnpm bench:complete` has not finished |
| `pnpm keys create <label> [--daily N] [--site URL]` | Makes an access key for one recipient, under a label that names them in the log, allowed N searches a UTC day (default 10), and prints its access link once. Only the key's SHA-256 is stored, so the link cannot be shown again. `--site` defaults to `https://bench.abdulsami.dev` |
| `pnpm keys list` | Lists every key: active or revoked, its searches today (UTC) against its daily limit, how often it was refused today, when it was made, when its link was first and last opened, and its last search. An email scanner or link preview can open a link before its recipient does, so an opening alone does not show who opened it |
| `pnpm keys revoke <label>` | Turns a key off for good. Its link and the cookie it set stop working on the next search |
| `pnpm keys log [--label L] [--limit N]` | Prints the latest live searches, newest first (default 50): time, key label, outcome, latency as the benchmark measures it and the page shows it, how long the visitor waited, cost and the query |
| `pnpm examples --budget D [--voyage-tier free\|1]` | Runs D1, D3, D5, D7, D8 and D9 through the full funnel on Haiku and stores them as the Search page's examples, replacing the stored set only if every search succeeds. `D` is the most the `examples` ledger job may spend in total, across all its runs |
| `pnpm bench:misses <run id>` | Works out again who each search of a finished run missed, with one reason each and the evidence from the visible record, and replaces that run's misses only. `pnpm bench` does this at the end of every run; this is for runs saved before, or after the reasons change. It refuses if the chunks or embeddings changed since the run. Free: no model calls |
| `pnpm judge --plan` | Prints the judge check's calls and pairs, how true and false pairs balance by field and by where the evidence sits, and what the ledger reserves for each judge: all of a batch before it starts, each DeepSeek call as it starts. Free: no model calls |
| `pnpm judge --judge haiku\|sonnet\|deepseek --budget D [--trial N]` | Runs one judge of the judge check on every pair, or with `--trial` on the first N calls of a fixed shuffle, and prints its accuracy, false-pass and false-fail rates with 95% intervals, split by field and by where the evidence sits, its tokens, cost and projected full cost, and for DeepSeek its latency. `D` is the most its ledger job (`judge-<judge>`, or `judge-trial-<judge>-<N>` for a trial of N calls) may spend in total. Safe to stop and run again |
| `pnpm judge --store` | Compares the three judges' full runs on the same pairs and stores them in `bench.judge_check` for the site (needs migration 0014) |
| `pnpm judge:overlap` | Compares the judge check's own searches in code with every dev and test brief (below), printing only the ids of its own searches. Free: no model calls |
| `pnpm method:example <person id> <dev brief id>` | Writes the Method page's worked example to `src/lib/worked-example.json`: the person's hidden seats, visible work history, the note planned to tell of their newest seat and the brief's rule. Refuses a test brief, someone outside the brief's answer key and a profile that is not stale. The site's login cannot read hidden facts, so the page reads this file. Free: no model calls |

## Spend limits

Every paid call goes through one function, `paidCall` in `src/lib/spend.ts`, which writes to a `spend` table in the
database:

1. Before the call, it reserves the most the call could cost. If that would take the job past its own budget, or the
   provider past its total cap, it stops with an error and the call is never made.
2. After the call, it replaces the reservation with the actual cost from the provider's reported token usage and
   prints the job's running total.

Reserving and settling are database functions (`reserve_spend`, `settle_spend`). A reservation is settled once;
settling it again at the same cost, as a retry after a lost reply does, changes nothing. Live search has its own pair,
described under Live search below. The ledger refuses an amount that is negative, NaN or infinite.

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

**Notes are written by a model, and only from their plan.** `pnpm notes` makes one call per person to DeepSeek V4.1
Flash on Hive (thinking off, JSON mode) and gets back all of that person's notes, each 40 to 150 words. The prompt
holds only the facts each note must carry, each with how to word it, each note's date, kind, recruiter (one of six
voices, with two of that recruiter's eight habits for this note), how to open it, something the person did in the
conversation for the note to show, at most one subject from the person's own work and one personal topic, and a rule
against adding any fact of a kind a brief can test (jobs, companies, dates, places, relocation, pay, availability,
wishes, past searches and company details), even as a hint. It also forbids saying whether a wanted role would be a
promotion, judging a move's size or a person's readiness, and lines about what was not discussed. About a third of facts are worded plainly, in the words a search would use; the rest are
said another way that a careful reader still takes in exactly one way: a relative in a district named with its state
or country, a city's nickname, "has told her boss she is leaving" for actively looking, pay said aloud, "the most
senior finance job at a company, the one that reports to the chief executive". A wanted role is worded so it reads
the same from any current level. Company names, years, pay inside its band and the level of a title are always exact.
The wording, topics, habits, opening and manner are drawn from the seed for each person, fact and note, so they are
reproducible and leave the firm unchanged. About 85% of notes get one work subject, drawn from 20 for the function of
the person's last job, and about a third get a personal topic, from 48; across all 60,555 notes no subject or topic is in more than 1% of
notes. The prompt never holds the briefs,
the answer keys, who was planted, or any fact the plan does not give that note. `--sample` writes 200 people chosen to
cover every development brief's matches and near-misses (`notesSample` in `src/lib/notes-job.ts`). The database
never records why a person was chosen, but until everyone has notes, the people who have them are the sample. When a
run has covered every person, its last step stores all note chunks again, unchanged and in person order, so their ids
no longer show who was written first.

Each note is stored once, as a `note` chunk: a context line (name, current title, kind, date), then the note.

**Every reply is checked before it is kept.** First its shape and length, then a word scan (`src/lib/notes-scan.ts`)
for what fixed words find reliably: a planned company, year, pay figure or relocation city missing, or an unplanned
company, year, pay figure or place present; a wanted role written as one the person is seeking, searching, hunting or
looking for, which reads as a job search, in a note not planned to say they are actively looking; and revenue put
another way with an amount other than its band's ends, such as "between ten and fifteen million" for $10-50M. Then a blind reading (`src/lib/notes-reading.ts`): a second call to the
same model at temperature 0, which sees only the notes, never the plan, and lists every fact they state as structured
data, including hints about job search, moving, pay or the next role, wording that frames a role as a step up, and jobs
implied without a company. A place the person would move to is read in the note's own words, with its district, state
or country, and code maps it to a city only when nothing is left but that one city's names and joining words, so the
reader needs no geography. Code compares that list with the plan, both ways, and a level it cannot tell counts as a
failure; the writer's own words for a wanted role, such as "wants to lead finance next as a senior director", are not a
step up. A job read with no function and no level, such as "her current job", states no fact when it names no company,
or names the company of the job held on the note's date and can only be that job. The reader sees all of a person's
notes at once and sometimes fills a note's "where she is now" in with the job from another note, so that job does not
count against a note that gives none of its company, level, scope or function, in any words, outside the wanted role's
own. The word scan lets a company detail said plainly use its own words once beside a detail meant to be put another
way, in a sentence that names its company and not the other one, or for a listed company's stage and ownership, and
does not take a city's other name, such as Haight-Ashbury, for the company Ashbury Solutions. A person whose notes lose, add or change a fact is written again, up to ten writes (each read at most twice),
and then reported. Each write after the first gets the same prompt followed by one line per problem the checks found in
the previous write, such as a lowercased name, a planned fact that did not come across or an added one; a line never
quotes the plain words of a fact meant to be put another way, and a misread job or past search is named by its company
and the part that read back differently. A damaged record or a reply that fails its last check skips that person, and
the run goes on; a problem with the whole run, such as the ledger, the disk or Hive refusing the key, stops it.

The raw responses are kept out of the database and out of git, in `.notes/seed-<seed>/`, one file per person with
every write and reading made for them. A person counts as done once an accepted reply is saved there, so the job can
be stopped at any point and run again: it never calls again for a done person, rebuilds their chunks from the saved
reply if the database lost them, at no cost, and a reply saved before its reading only has the reading made. Each call
is written to that file before it is sent, so a crash between paying and saving is still counted, at its maximum
cost. A call that gets no reply within two minutes by the wall clock (so a laptop that slept counts as an outage), or
an HTTP 408, 429 or 5xx, is an outage, not a try: it uses none of the person's ten writes or two readings, new calls
pause, and one call at a time probes Hive, waiting from 2 seconds up to a minute between probes. After 30 minutes
without an answer the job stops, and running it again carries on. A reading Hive does not answer is made again later
without writing again, so an outage never throws away a paid write; only two answered readings that cannot be used
count against the write. A 405 (out of credit) or a rejected key stops the job at once, and the
report always gives the first cause of a stop. Database steps that are safe to repeat are retried for about two
minutes when the connection drops, and a dropped connection is replaced rather than ending the process; a call's
reserved cost stays in the ledger at its maximum until its real cost replaces it, so a cost is never lost. The job
prints a progress line every 30 seconds (people done, rate, time left, spend and share of prompt tokens cached) and a
final report however it ends. Only one notes job runs at a time: it holds `.notes/seed-<seed>/.lock`, which records
its process id and start time, and a lock whose process has ended is taken over; when the lock is in the way the
message names the file and says it is safe to delete only if no notes job is running. Notes written by an older
prompt, or that no longer pass the current word scan, stay until `--rewrite` asks for them again, and the first new
write is told what the scan now finds in them; notes whose facts
have changed are reported and never kept silently.

A person whose ten writes all fail is reported and left without notes; a rerun does not pay for them again. Each run
with `--failed` gives each such person among those chosen one more round: first their saved writes from every
earlier round are checked again with the current checks, newest first, and one that passes is accepted at no cost, or
for the price of its reading when it never had one. What the first check found is kept beside the new result. If none
passes they get ten more writes, marked as round 2, 3 and so on in their raw file, each told what was wrong with the
write before. Nobody else is written again. Stopping and rerunning carries on an unfinished round rather than starting
another, and only a round that is used up lets the next `--failed` start a new one.

Notes cost money, so `pnpm generate` keeps them: it replaces every other table the generator owns but leaves note
chunks and the people they belong to, and refuses to run if the new firm would make any stored note wrong (another
seed, a size without those people, or a changed plan). To drop notes on purpose, delete their chunks; the raw
responses stay on disk and rebuild them.

**Measuring the blind reading.** `pnpm notes:eval --budget D` runs the reading, and the word scan, over a fixed set of
notes whose errors are known (`scripts/notes-reading-cases.ts`: 130 with an error, real ones from earlier runs and
planted ones, and 44 that are right) and reports how many errors each catches and how many right notes each rejects.
The set is never in the prompt. Readings are kept on disk by the note's text. On 2026-12-16, with places read in the
note's own words, the reading alone caught 76 of the 130 errors (58.5%) and the reading with the word scan 126
(96.9%), as before; each rejected 1 of the 44 right notes (2.3%), against 3 before. With `--haiku` the same set
measures the spot check: it caught 67 of the 68 notes with a wrong, lost or added fact (98.5%) and flagged 7 of the
44 right ones (15.9%). The errors include wording faults, such as saying how a fact was said, ending on the call or the note,
labelled fields, a lowercased name, or a sentence a reader cannot follow.

**Every tested fact has evidence.** The firm's own tests show that the visible record and the note plan together
carry every hidden fact a brief can test, and a note the job accepts was read back by the blind reading with every
planned fact found. Acceptance does not cover whether a person has accepted notes at all, whether they are stored as
accepted, or which version of the checks accepted them: the reading and its comparison changed during the sample runs
under the same prompt. `pnpm notes:evidence` checks those for everyone in a dev or test answer key: each tested fact
must come from the CRM's own fields or from an accepted note for the person's current facts, stored as accepted,
whose saved reading, compared with its plan again for lost facts only, holds every planned fact. It does not check
that the blind reading itself was right; the spot check measures that.

**A second opinion on a sample.** `pnpm notes:check` reads every stored note of the people asked for again with the
same word scan, and a fixed random `--spot N` of them with a spot check (`src/lib/notes-spot-check.ts`) in which
Claude Haiku 5.5, a different model family from the writer, thinks first and then reads each note without its plan,
with the same instructions and comparison as the blind reading, except that only facts count: sentences it finds
unclear do not. The page marks the other notes as not spot-checked.
Readings are kept on disk by the note's text, so a rerun pays only for notes it has not read. It also reports how
often people were written again and why, the cost per person including readings, and a projection to 20,000 people,
and writes a page that shows each note next to its planned facts, each marked plain or indirect with the instruction
the writer was given for it, such as the one pay figure code picked inside the band. With `--all` it checks the whole
firm instead: the word scan over every stored note and the spot check over a fixed random `--spot N` of them, each
note's place in that choice drawn from its own random stream. The choice is fixed only once everyone's notes are
stored: until then a note stored later can take the place of one chosen before. It prints who
has all their planned notes and the findings, and lists each flagged note with its planned facts and the reason in
`--out` for reading by hand. The spot check flagged about 14% of good sample notes, mostly reading talk about work as a
hint, so read the flagged notes before quoting its share as a leak rate.

**Pipelines cannot read the hidden facts, and the database enforces it.** Hidden facts live in the `hidden` schema, the
visible record in `visible`, and stored runs in `bench`. There are three logins:

| Login | Used by | Can read |
| --- | --- | --- |
| `postgres` (`DATABASE_URL`) | the generator, the answer-key builder, the harness and the scorer | everything |
| `bench_pipeline` (`PIPELINE_DATABASE_URL`) | every pipeline | the visible record only |
| `bench_site` (`SITE_DATABASE_URL`) | the website | stored runs only |
| `bench_live` (`LIVE_DATABASE_URL`) | the website's live search | no table at all; it can only call live search's and the spend ledger's functions |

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
visible details, one chunk per past-search line, and one chunk per written note. A full recruiter sentence is reduced to its stemmed words joined with OR, because requiring every word would
match almost nobody; `ts_rank` then ranks people who match more of the words, more often, first. A person scores their
best chunk plus 10% for each other matching chunk. Each chunk's text vector is stored once, in `visible.chunk_search`, so
a search ranks chunks without rebuilding them (see [docs/providers.md](docs/providers.md) for the timings).

**Vector pipeline.** Every chunk is embedded once with Voyage's `voyage-4` at 512 dimensions and stored as a 16-bit
`halfvec`, keyed by the SHA-256 of its text, so a chunk stored again under a new id, as the notes job does, keeps its
embedding (the size and the key are explained in [docs/providers.md](docs/providers.md)). A search embeds the
recruiter's sentence as a query and scores each person by their best chunk's cosine similarity. It first reads a
512-bit string kept beside each embedding, the sign of each of its numbers, and scores in full only the 6,000 chunks
whose signs differ least from the query's; on the dev briefs that keeps every person of exact scoring's top 100.
Unlike Keyword, it adds nothing for a person's other close chunks (see [docs/providers.md](docs/providers.md) for why
and the measurements). `pnpm embed` is resumable: it embeds only texts
with no embedding yet, a batch at a time, so a stopped run carries on and a second run pays nothing.

**Hybrid pipeline.** Keyword's and Vector's rankings of people fused with reciprocal rank fusion in one database
function: each person scores 1 / (60 + rank) in each of the two rankings, over each one's top 200, and the sums are
ranked. Rank fusion needs no tuning between the two very different scores; 60 is the constant from the paper that
introduced it.

**Hybrid + rerank pipeline.** Hybrid's top 100 people, reordered by Voyage's `rerank-3` reading each person's whole
visible record (every chunk of theirs: profile, past searches, then notes) against the sentence. Reordering inside the
top 100 cannot change recall in the top 100; it can only move answer-key people into the top 10 and top 30.

**Funnel retrieval pipeline** (`funnel`, in `src/lib/funnel.ts`). The funnel without its criteria check: it parses
the sentence into criteria, searches a structured lane and a notes lane at the same time, and merges them into one
pool. `funnel()` runs the first two steps as two branches at the same time (parse, then search the structured lane;
embed, then search the notes lane), then merges. There is no reranker: on the dev briefs the merged order put as many
right people in the top 10 and 30 as the reranker's order did, for one paid call and about 1.5 s less
([docs/tuning.md](docs/tuning.md)).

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
     its top 500.
   - **Notes lane:** Vector over every chunk (profiles, notes, past-search lines) for the whole sentence, with no
     filter, so it finds people whose facts are only in notes or whose work history is stale. It keeps its top 500.
     Keyword is left out: on the dev briefs it added people who share the sentence's words but not its meaning.
3. **Merge.** Reciprocal rank fusion: the notes lane adds 1 / (60 + rank) for each person it found and the
   structured lane twice that, since it matched the seat on the CRM's own fields. Someone both lanes found ranks
   above someone only one found at the same place. The best 500 form the **pool**. When a past search is a
   must-have, only people with a past-search line stay in it: the firm's past searches are its own complete record. The
   parser writes a search for people the firm never had in a past search ("never contacted by us") as `other`, not as
   a past search, so it keeps everyone.
   The result also says which people each lane found, which the Misses page uses to tell a person a hard filter
   excluded.

Every setting that can be tuned (the depths of each lane, the pool of 500, the merge constant and the structured
lane's weight, the boost weights) is `FUNNEL_SETTINGS` in `src/lib/funnel.ts`. The parsing model and effort are fixed in
`src/lib/funnel-criteria.ts`. A run that includes the funnel saves both as `funnel` in its settings. Settings are tuned on the dev briefs only. A sentence
about two different jobs ("moved from fintech into healthtech") is read as one seat plus `other`, which only the notes
lane and the criteria check see.

**Full funnel pipelines** (`full_funnel_haiku` and `full_funnel_sonnet`, in `src/lib/full-funnel.ts`). The funnel's
three steps, then two more; the two differ only in the model that checks.

4. **Check.** The pool is checked in pages, in the funnel's order, the people of a page at the same time (`Review`,
   saved with the run as `criteriaCheck`). The review stops at the end of a page once the last people it judged,
   as many as a set number of pages holds, all failed a must-have, or at a set depth; a person whose check was refused,
   cut off or got no answer was not judged and counts neither way. There are two (`REVIEWS`): **fixed** is one page of
   the top 50, which live search and the stored examples ask for by name; **adaptive**, the benchmark's default, goes on in pages of 10
   until 40 people judged in a row fail, up to 500. On the dev briefs
   adaptive found far more right people on broad searches, but reviewed nearly four times as many and, a page at a
   time, took several times as long ([docs/tuning.md](docs/tuning.md)). Each person is read from the
   visible record (`src/lib/visible-record.ts`): profile, notes oldest first with their dates, past-search lines, and
   the CRM's record of every company a note or past-search line names, as whole words, that the work history does not.
   The model reads one person per call (`src/lib/criteria-check.ts`) and gives, for every criterion, pass or fail, the
   part it relied on and a quote from it. The instructions and the search's criteria are the same for every person, so
   both are cached; only the record is read at full price. Every quote is looked for in the stored text
   (`src/lib/quote.ts`), allowing only different spacing and quotation marks, and only on whole words. A pass whose
   quote is not there becomes a fail marked unproven, and a fail keeps its quote only if it is there. A refusal, a
   reply cut off at its token limit, or a request that got no answer is reported for that person and passes nothing;
   the search goes on. An error answer (a 4xx, or a 429 or 5xx still there after retries), which every person would
   hit, or a bug stops the search. The records of everyone the review can reach are read first, and before the first
   call the spend ledger reserves the whole review, the most every one of those checks could cost, so a search whose
   budget cannot cover it refuses to start its check rather than stop half way and lose the checks it paid for. For
   an adaptive review that is 500 people's most, at least $1.70 on Haiku and more for longer records, which `--check-budget` must leave room for; on
   Sonnet it would be past the account's cap, so a run refuses adaptive review on Sonnet before it starts: choose
   `--review fixed`, or leave the Sonnet funnel out with `--pipeline`. Checks run 20 at a time, live search's 25: the account refuses with a 429 beyond 25 requests in
   flight, which its rate-limit headers do not show, and the check waits each one out. Each person's check is handed to the caller as soon as it is
   read, so a live search can show it.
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

Search runs as functions in the `visible` schema (`keyword_people`, `vector_people`, `hybrid_people`), each granted to
the pipeline login by name and running with its rights, so they read the visible record and nothing else.

**Pipeline interface.** Every pipeline is called through `search()` in `src/lib/pipelines.ts`: a pipeline name, a query,
a limit and optionally the people to search in, plus one object with what the pipeline needs: a Voyage client for
the pipelines that embed or rerank, a query parser for the funnel, and optionally a clock. Ranked people, latency and
usage come out, and for the funnel its criteria and lanes. Usage lists every paid call with its tokens, cost and
time, and each goes through the spend ledger.

**Scores.** Recall in the top 100 is the share of the answer key in a pipeline's top 100. Precision in the top 10 and
top 30 is the share of those places held by answer-key people; a shorter list counts its empty places as misses.
Only one benchmark runs against the database at a time: a run holds a Postgres session advisory lock from start to end
(and a resumed run too), and another `pnpm bench` refuses while it is held, since a second run would slow the first
one's searches or carry on the same run. Postgres lets the lock go when the run's connection closes, so a killed run
leaves none behind. It needs a connection string that keeps its session: Supabase's session pooler on port 5432 does,
the transaction pooler on port 6543 would not.

Latency is end to end on the machine running the benchmark. Before its timed searches, a run (and each resume) makes
one untimed search with each pipeline, so no timed search pays for opening the connection or for reading from disk
the tables the searches after it find in memory; the warm-up's cost is in the spend ledger and printed, not in any
search's cost. Each brief then starts with the next pipeline in turn (D1 with Keyword, D2 with Vector, and so on), so
no pipeline always runs right after the one that has just read the same tables. Latency leaves out what is not
the pipeline's: our pacing to Voyage's rate limit, which depends on the account's tier; the spend ledger's bookkeeping
around each paid call; and every request Voyage refused with HTTP 429, with the wait after it, also when it came
before a request that got no answer. Time lost to a Voyage
5xx error, with the backoff after it, stays in. A Voyage request with no answer in 60 seconds, or whose connection
drops, is sent again, up to three attempts in all; the time it lost stays in latency too, and each attempt is reserved
in the spend ledger on its own, since Voyage may have billed one that never answered. A search's cost is that of its
answered calls; a lost attempt stays in the ledger at its maximum cost, which the bench job's total printed at the
end of a run includes. A search that still fails stops the run, which `pnpm bench --resume` carries on; the run's
running total then starts from what its saved searches cost. A rerank split over several
requests on the free tier counts the time of each request, added up. The funnel's two branches run at the same
time, so its latency is the slower branch, each less its own left-out time, plus the merge: a rate-limit
wait in one branch does not hide time spent in the other. A run stores its settings (code commit, firm seed
and size, the people searched, briefs, pipelines, a hash of the chunks and embeddings it searched, when it was carried
on, and how many Voyage requests got no answer over all its attempts), every brief's scores, latency, cost, each paid call's tokens, cost,
latency and the time its latency leaves out, and the ranking. A run with `--sample` searches only the 200 people of
the notes sample in every pipeline, scores against the part of each answer key among them, saves their ids as `people` in its settings,
and refuses a brief with nobody from its answer key among them. The sample holds at least 6 matches and 4 planted
near-misses of every dev brief out of only 200 people, so its scores are far easier than the full firm's and are for
comparing pipelines only. Only a finished
run can be published, and the database allows at most one published run.

**Results page.** It reads the published run on every request through the `bench_site` login, so a newly published run
appears without a redeploy, and the build never needs the database. It scores the run's test briefs, or its dev briefs
when it has no test briefs and then says so, and says when the run searched only a sample. It shows quality against
cost per search (recall in the top 100 and precision in the top 10, one dot per pipeline), the pipeline diagram, a table
per pipeline with median and 95th percentile latency and cost, and a table by family. Its data shaping is in
`src/lib/results.ts`; the charts are plain HTML and CSS drawn on the server, and the only client code counts up the
figures in the hero.

Two views appear only when the published run holds their data; a run without it shows neither:

| View | Shown when | Saved where |
| --- | --- | --- |
| Findings | `bench.run.findings` holds 1 to 4 `{ "title", "body" }` objects | a `findings jsonb` column on `bench.run` |
| Recall by review depth | every scored brief of one pipeline has `bench.result.recall_by_depth` | a `recall_by_depth jsonb` column on `bench.result`: `{ "points": [{ "reviewed", "recall" }], "fixed", "adaptive" }` |

`recall_by_depth` holds, for one brief, the recall in the top 100 when the criteria check reviews the top `reviewed`
people, and the scores of two reviews, each `{ "reviewed", "recallAt100", "precisionAt10", "precisionAt30",
"rPrecision", "costUsd" }`: `fixed`, the first 50 people, and `adaptive`, what the live search really did. `costUsd`
is the search at live price with only that review's checks, from each person's own check call, or null when the run
did not keep whose call it was. A sweep saved before both reviews were kept shows its points only. Every result row
also has `r_precision`, its precision in the top R where R is the brief's answer key size (migration
`0016_r_precision`; it is null on rows saved before). A pipeline that keeps only its top 100 has none for an answer key
over 100; a full funnel works it out from its whole order.

### A test run in two steps

The full funnel's live row is adaptive review's: the ranking, the top 100, the misses and its latency. Reading the
funnel deeper, and checking on Sonnet as well, would cost twice as much live, so a test run is finished by the batch
API at half price:

1. `pnpm bench --set test --pipeline keyword,vector,hybrid,hybrid_rerank,funnel,full_funnel_haiku --budget D
   --parse-budget P --check-budget C` runs every search live and measures its latency. The full funnel also saves its
   whole order (`detail.reachable`), so the second step knows who it would have read next.
2. `pnpm bench:complete <run id> --budget D [--depth 300|500] [--plan]` then, from that order:
   - checks on Haiku, by batch, the people adaptive review did not read, down to 300 (or 500) a brief, so the first 50
     are always read;
   - checks on Sonnet, by batch, the first 50 people of each brief, with the same records, criteria and prompt as
     Haiku's, and saves them as `full_funnel_sonnet` rows ranked as a fixed review ranks them, with the batch cost of
     its checks plus the parse and embedding it reuses, and no latency;
   - with no further paid call, saves `recall_by_depth` on Haiku's rows, and in the run's settings `reviewSweep:
     { depth, api: "batch", costUsd, commit }`, `batchPipelines: ["full_funnel_sonnet"]` and `modelAgreement`, each
     model's agreement with the hidden facts on the first 50 people of each brief. The run keeps its own `commit`;
     `reviewSweep.commit` is the second step's.

   `--plan` spends nothing: it prints, from the run's own records and the mean tokens of its live Haiku checks, how many
   checks each part makes, what they should cost and the most they could, and refuses when what is left under the
   job's budget (ledger job `bench-complete-<run id>`) or Anthropic's cap cannot cover them. Sonnet's estimate is the
   dearer of Haiku's times what Sonnet spent against Haiku on the same calls in the stored judge check, and what
   Sonnet's own checks cost by batch in completed runs, or, without either, Haiku's tokens at Sonnet's price; the plan
   says which. Without `--plan` it prints the same, then sends batches of at most 50
   people of one brief and model, each reserved at its most in the spend ledger before it is sent and settled at its
   real cost; they go out in turns while what is left covers them. Each batch's id, state and raw replies are kept in
   `.checks/bench-run-<run id>/`, written to a temporary file and renamed, so the command is safe to stop and run
   again: it first collects every batch sent before by its id, which spends nothing new and frees what they hold
   reserved, then checks the budget for the rest, and pays for none twice. A batch that does not fit while others are
   out waits for them to settle. Only one copy runs at a time, under the
   bench's lock. A refused or cut-off check is a verdict, kept as such, and never passes; a check that expired,
   errored or got no answer is sent again by the next run of the command, and nothing is saved until every check has
   an answer. It stops if the ledger holds more of this run's batches than the folder, rather than pay again. It
   refuses unless the working tree is clean, and unless the check's settings, prompt and records would send what the
   live review could have, so a later commit that changes none of them can complete the run.

`pnpm bench:publish` refuses a dev, sample or partial run, and a test run reviewed adaptively whose second step is
missing, and says what to run.
`pnpm bench:publish <run id> --findings findings.json` writes 1 to 4 findings, a JSON array of `{ "title", "body" }`,
on the run as it publishes it; their numbers are the writer's to take from the run.

Latency comes only from live calls. A run whose settings list pipelines as `"batchPipelines": ["<pipeline>"]`, because
their model calls went through the batch API, shows their latency as not measured, whatever `latency_ms` holds.

**Search page.** `/search` shows example searches anyone can open, with no access link. Each was run ahead of time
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

**Live search.** An access link, `/access?key=...` from `pnpm keys create`, unlocks the search box with one click.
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

## Judge check

How often each model is right when it judges a person against a criterion whose truth is known, apart from any
search. Three judges see the same pairs with the criteria check's own prompt: Haiku and Sonnet through the batch API
with the criteria check's settings (`CHECK_SETTINGS`: adaptive thinking at medium effort), and DeepSeek V4.1 Flash on
Hive, live, thinking at high effort. It is an extra row beside the pipelines, not a seventh pipeline, and it does not
replace Haiku in live search. Its results never change the criteria check's prompt or settings.

What it means: it is measured only on records that hold the answer, with people chosen because they meet or miss one
criterion, so it is likely higher than in a real search, and it is not the Results page's criteria-check accuracy.
Nobody who meets a whole search is drawn, so the check does not measure how often a right person is wrongly rejected.
Four more things qualify it. **DeepSeek V4.1 Flash also wrote the notes the judges read**, so it may find its own
wording easier to read; truth comes from the hidden facts, not the notes, so the scoring is not circular. The criteria
check's prompt was written from Haiku's own mistakes on the dev briefs, which may favour Haiku. Accuracy counts each
criterion by itself, including on people who fail the search anyway, and when none of a person's jobs meets every job
criterion, the answer depends on which job the model judges them by. And the count of near-misses let through was
added after Sonnet's and DeepSeek's results had been seen. Each stored judge
carries these sentences and its thinking or effort setting (`meaning`, `caveats`, `thinking`), so any page that shows
the result can print them.

**Searches.** Fourteen searches of its own (`src/lib/judge-searches.ts`), written as ready-made criteria, three
must-haves each, covering every field but `other` three times and all six families. Each sentence says exactly what its
criteria accept: a job criterion with no years is met by any job the person held, so the sentence says "has worked",
and "heads of product" is VP or SVP. Two checks keep them apart from the dev and test briefs. `pnpm judge:overlap`
checks in code that no search shares a rule part with a brief (its relocation, availability, pay, job wanted next or
past search condition is never a brief's), and that neither the people a search matches nor the people its job criteria
match overlap a brief's by half or more. A reader who can see the briefs also compared each search with them by
meaning, and the searches too near in meaning to a brief were replaced.

**Pairs.** A pair is one person and one criterion; one call judges a person against all three criteria of a search.
For each criterion, `drawJudgeCases` takes two people who fail only that criterion (near-misses) and two who meet only
it, so each field is about as often true as false: 158 calls and 474 pairs, 238 true and 236 false (`pnpm judge
--plan`). The people are a fixed shuffle by the firm's seed. Truth is `criteriaTruth` on the hidden facts; a person
whose truth on a criterion cannot be told is never drawn, nor one whose visible record cannot show it (`recordShows`):
a job criterion needs every job they held in the profile or a stored note, a true company detail needs the CRM record or
a stored note to give it, and a true relocation, availability, pay or job wanted next needs a stored note planned to
carry it. Each pair is labelled with where its evidence sits (`evidencePlace`): notes, the profile, or a past-search
line.

**Scores.** For each judge, overall, by field and by where the evidence sits: accuracy, false passes over the false
pairs and false fails over the true ones. The verdict scored is the one the judge gave: a pass whose quote is not in the
record still counts as a pass, and such unproven passes are counted for each judge. A call refused, cut off or
unreadable gives its pairs no verdict, and a pair with no verdict is wrong: it counts against accuracy and stays in the
pairs the error rates are taken over, but is neither a false pass nor a false fail, so 1 - accuracy is false passes,
false fails and pairs with no verdict over all pairs. How many there were is stored.

What decides a search's result is whether a person who misses one criterion is let through, so each judge also has
**near-misses let through** (`nearMissesLetThrough`): of the people who miss exactly one criterion of their search,
how many the judge passed on all three. A call with no verdict lets no one through. Each near-miss is one call, so its
interval is Wilson's over the near-misses themselves. On the saved runs, Sonnet let through 2 of 80 (2.5%, 95% 0.7% to
8.7%) and DeepSeek 3 of 80 (3.8%, 95% 1.3% to 10.5%).

The three pairs of one call are one reply about one person, so they are not independent. Each rate's 95% interval is
Wilson's, taken at the number of independent pairs the pairs are worth if every call's pairs went the same way:
(m1 + m2 + ...)^2 / (m1^2 + m2^2 + ...) for calls giving m1, m2, ... pairs, which is the number of calls when each
gives the same number, and every pair in a split by field, where each call gives one. Such an interval is never too
narrow, though it can be wider than needed. Two judges are compared on the same pairs by the difference in their
accuracy and an exact sign test over calls: the judge that got more of a call's pairs right takes the call, ties say
nothing, and the p value is the chance of calls splitting at least that unevenly if the judges were equally good. No
difference is labelled real or not.

Cost comes from the ledger; latency, live calls only, so DeepSeek's alone. `pnpm judge --store` saves one row per judge
in `bench.judge_check` (migration 0014), which the site's login can read. It scores each saved run again from its
pairs and stores the current meaning and caveats, so a run saved before either changed need not be run again. A batch's state and results and every Hive
call are kept in `.checks/judge/<job>/`. Run again with the same arguments, a judge waits on its saved batch instead
of making another, and reads every answered Hive call instead of paying for it again; only a Hive call that got no
answer, such as one in flight when the run was killed, is made again. Each trial size is its own ledger job and
folder, so a trial of another size pays for its own calls and its cost is not mixed with another's.

**Trial (2026-12-17), on the searches as they were then.** Haiku on 10 calls cost $0.0019, Sonnet on 3 $0.0072,
DeepSeek on 10 $0.0073. Projected for all 158 calls: Haiku about $0.03, Sonnet about $0.38, DeepSeek about $0.11, with
a median DeepSeek call of 5.8 seconds (90th percentile 15.2) and about two minutes for all its calls. A batch of 10 took
about seven minutes. The ledger reserves each batch's most before it starts, $0.29 for Haiku and $4.19 for Sonnet, so
their budgets must cover that, though both spend far less.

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
