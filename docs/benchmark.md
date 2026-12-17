# Running the benchmark

How a run is scored, timed, finished and published, and how every paid call is capped. The commands are in
[commands.md](commands.md); how the test run is read is fixed in [test-plan.md](test-plan.md).

## Scores

Recall in the top 100 is the share of the answer key in a pipeline's top 100. Precision in the top 10 and
top 30 is the share of those places held by answer-key people; a shorter list counts its empty places as misses.
Only one benchmark runs against the database at a time: a run holds a Postgres session advisory lock from start to end
(and a resumed run too), and another `pnpm bench` refuses while it is held, since a second run would slow the first
one's searches or carry on the same run. Postgres lets the lock go when the run's connection closes, so a killed run
leaves none behind. It needs a connection string that keeps its session: Neon's direct host does, its pooled host
(`-pooler`, PgBouncer in transaction mode) would not.


## Latency and what a run stores

Latency is end to end on the machine running the benchmark. Before its timed searches, a run (and each resume) first
vacuums `visible.chunk_search`, which brings BM25's word statistics up to date, so Keyword scores the chunks as they
stand and its scores cannot shift mid-run. It then makes one untimed search with each pipeline, so no timed search pays for opening the connection or for reading from disk
the tables the searches after it find in memory; the warm-up's cost is in the spend ledger and printed, not in any
search's cost. Each brief then starts with the next pipeline in turn (D1 with Keyword, D2 with Vector, and so on), so
no pipeline always runs right after the one that has just read the same tables. The other pipelines run one search at
a time, in that order, with nothing beside them. The DeepSeek full funnel's searches run after all of them, 3 at a time
(`DEEPSEEK_AT_ONCE` in `src/lib/bench.ts`, saved in the run's settings as `deepseekAtOnce`): each starts with a
retrieval and record reads on the same database, which would skew the others' latency, then waits on Hive nearly all
its time. So DeepSeek's latency was measured under that load. A failure before them stops the run, and DeepSeek's never
start; once a DeepSeek search fails, no new one starts, and those in flight finish, and are saved if they complete,
before the run is marked failed. Latency leaves out what is not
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
wait in one branch does not hide time spent in the other. The DeepSeek full funnel's checks go to Hive through the
notes job's client (`openHive` in `src/lib/notes-hive.ts`), paced to 4 requests a second, under Hive's limit of 5. A
429, a timeout after 120 seconds or a 5xx pauses every call, then one is tried again after a wait that doubles up to a
minute, for up to 30 minutes in one outage, after which the run stops. So a DeepSeek check's latency is only its
answered request's: the pacing, the ledger and every unanswered try with the wait after it are left out. Each
unanswered try stays in the ledger at its maximum, not in the search's cost. A page's checks run at the same time, so
a page takes as long as its slowest check, and the pages add up. A run stores its settings (code commit, firm seed
and size, the people searched, briefs, pipelines, a hash of the chunks and embeddings it searched, how many DeepSeek
searches ran at once, when it was carried on, and how many Voyage requests got no answer over all its attempts), every brief's scores, latency, cost, each paid call's tokens, cost,
latency and the time its latency leaves out, and the ranking. A run with `--sample` searches only the 200 people of
the notes sample in every pipeline, scores against the part of each answer key among them, saves their ids as `people` in its settings,
and refuses a brief with nobody from its answer key among them. The sample holds at least 6 matches and 4 planted
near-misses of every dev brief out of only 200 people, so its scores are far easier than the full firm's and are for
comparing pipelines only. Only a finished
run can be published, and the database allows at most one published run.

## A test run in two steps

The full funnel's live row is adaptive review's: the ranking, the top 100, the misses and its latency. Reading the
funnel deeper, and checking on Sonnet as well, would cost twice as much live, so a test run is finished by the batch
API at half price:

1. `pnpm bench --set test --pipeline keyword,vector,hybrid,hybrid_rerank,funnel,full_funnel_haiku,full_funnel_deepseek
   --budget D --parse-budget P --check-budget C --deepseek-budget K` runs every search live and measures its latency.
   Each full funnel also saves its whole order (`detail.reachable`), so the second step knows who it would have read
   next. The DeepSeek full funnel's adaptive review is done here, live on Hive; it has no second step.
2. `pnpm bench:complete <run id> --budget D [--depth 300|500|1000] [--plan]` then, from that order:
   - checks on Haiku, by batch, the people adaptive review did not read, down to 300 (or 500 or 1,000) a brief, so the first 50
     are always read;
   - checks on Sonnet, by batch, the first 50 people of each brief, with the same records, criteria and prompt as
     Haiku's, and saves them as `full_funnel_sonnet` rows ranked as a fixed review ranks them, with the batch cost of
     its checks plus the parse and embedding it reuses, and no latency;
   - with no further paid call, saves `recall_by_depth` on Haiku's rows, and in the run's settings `reviewSweep:
     { depth, api: "batch", costUsd, commit }`, `batchPipelines: ["full_funnel_sonnet"]` and `modelAgreement`, Haiku's
     and Sonnet's agreement with the hidden facts on the first 50 people of each brief (the Method page takes
     DeepSeek's from its own searches' checks). The run keeps its own `commit`;
     `reviewSweep.commit` is the second step's.

   With `--without-sonnet` it skips Sonnet: no Sonnet rows, `modelAgreement` for Haiku alone, and `sonnetLeftOut: true`
   in the settings, so publishing takes the run as whole and the pages leave Sonnet out instead of showing it missing.
   Sonnet is in none of the test plan's comparisons. The published run, 25, was completed this way: its second step
   checked down to 300 people a brief for $1.01 at batch price. A completion that has sent Sonnet's batches refuses `--without-sonnet`; one begun without it
   and run again with Sonnet collects Haiku's batches by their ids and pays for none twice.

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
on the run as it publishes it; their numbers are the writer's to take from the run. The file can instead be
`{ "findings": [...], "wronglyAccepted": { "pipeline", "reasons": [{ "what", "people" }] } }`, adding why one full
funnel's check accepted the wrong people, written by hand from reading the run.

### Wrongly accepted people

Publishing also counts, with the owner login, how many people each full funnel's check accepted wrongly, and saves
it in the run's settings as `accepted: { totals: { <pipeline>: {...} }, reasons }`. Over every scored search and
everyone the check read, past the first 100 too (`detail.checked`):

- `accepted`: people who pass every must-have (`passesMustHaves`);
- `acceptedWrongly`: those of them not in the search's answer key;
- `searchesNoneWrong`: searches with no one accepted wrongly, out of `searches`;
- `averageRightShare`: the share of accepted people who were right, search by search, then averaged;
- `rightRead`: answer-key people the check read;
- `rightTurnedDown`: those of them it did not accept, a refused, cut-off or failed check included.

`reasons` is the `wronglyAccepted` of the findings file, or null.

With the firm's hidden facts, which `pnpm bench:publish` regenerates from the stored seed (it refuses another firm
than the run's), it also saves `reading: { <pipeline>: { searches, misread } }`: the searches whose parsed must-haves,
applied to every person's hidden facts, do not pick exactly the answer key (`readExactly` in `src/lib/bench.ts`). The
job must-haves are checked in full, held together in one job; the others are judged by the brief's own condition of
the same kind, so their wording counts as understood. It was added after the test run, from its saved results. The
Results page shows it in its LLM evals section, with a sign test over the searches only one model misread when there
are two. Publishing refuses reasons for a pipeline the run
has no full funnel of, or whose `people` do not add up to its `acceptedWrongly`. The Results page shows the section
"How many matches were wrong" only when `reasons` is saved, with a table of each check's accepted, wrong and right
people turned down, and Jev's row when `pnpm jev --store` saved `jev` ([jev-check.md](jev-check.md)). Settings are read with a `z.object` schema, which drops
keys it does not know, so a site built before this field reads such a run unchanged.

Latency comes only from live calls. A run whose settings list pipelines as `"batchPipelines": ["<pipeline>"]`, because
their model calls went through the batch API, shows their latency as not measured, whatever `latency_ms` holds.

## Results page

It reads the published run on every request through the `bench_site` login, so a newly published run
appears without a redeploy, and the build never needs the database. It scores the run's test briefs, or its dev briefs
when it has no test briefs and then says so, and says when the run searched only a sample. It is at `/results` (the home page, `/`, is a short summary of the same run). It shows recall in the top
100 against cost per search (one dot per pipeline), a table per pipeline with median latency and cost, the wrongly
accepted people when the run holds their reasons, the four comparisons of [test-plan.md](test-plan.md), and a table by
family. The site names pipelines and scores in plain words ([pipelines.md](pipelines.md) maps them). How each pipeline works is on the Method page. Its
data shaping is in `src/lib/results.ts`; the charts are plain HTML and CSS drawn on the server, and the only client
code counts up the figures in the hero.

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

## Spend limits

Every paid call goes through one function, `paidCall` in `src/lib/spend.ts`, which writes to a `spend` table in the
database:

1. Before the call, it reserves the most the call could cost. If that would take the job past its own budget, or the
   provider past its total cap, it stops with an error and the call is never made.
2. After the call, it replaces the reservation with the actual cost from the provider's reported token usage and
   prints the job's running total.

Reserving and settling are database functions (`reserve_spend`, `settle_spend`). A reservation is settled once;
settling it again at the same cost, as a retry after a lost reply does, changes nothing. Live search has its own pair,
described in [site.md](site.md). The ledger refuses an amount that is negative, NaN or infinite.

The caps are $15 in total for Anthropic and $30 in total for DeepSeek V4.1 Flash on Hive (recorded in the ledger
under the provider name `deepseek`). The DeepSeek full funnel's checks are their own ledger job,
`criteria-check-deepseek`, held to `--deepseek-budget`; each call is reserved at its most as it starts. Because the ledger lives in the database, the
totals hold across separate processes, reruns and machines, including the deployed site. A call that fails part way
stays counted at its maximum, because the provider may have billed it. Prices and their sources are in
[providers.md](providers.md), which also lists the limits to set on each provider's side.
