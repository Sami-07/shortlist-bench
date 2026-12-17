# How the test run is read

Fixed on **17 December 2026**, before any pipeline in the comparisons below had run on a test brief. Nothing in this
plan changes after the scores are seen.

The keyword pipeline had: five trial runs on 15 December 2026 tried the benchmark's machinery, four on one test brief
each and one on all 40 briefs. Keyword is in none of the comparisons.

## What is measured

The main metric is **recall in the top 100**: of the people who truly match a brief, the share in a pipeline's first
100 results. The task is to find everyone who fits, so this is the number the benchmark is judged on.

Beside it, for every pipeline:

- **Precision in the top 10 and top 30:** of the first 10 or 30 results, the share who truly match.
- **R-precision:** precision in the top R, where R is how many people the brief's answer key holds. A brief with only
  12 right people caps precision in the top 30 at 40%; it does not cap R-precision. Only each search's top 100 is
  stored, so a brief whose answer key holds more than 100 people has no R-precision, and the page says so.
- **Latency** per search, shown only when it was measured on live calls.
- **Cost** per search, at list prices.

## The four comparisons

Each one is paired over the same 30 test briefs: for every brief, the first pipeline's score minus the second's.

| | Comparison | Metric | What it asks |
|---|---|---|---|
| 1 | Full funnel (Haiku, adaptive review) against Funnel retrieval | Recall in the top 100 | What checking people one by one with an LLM adds |
| 2 | Funnel retrieval against Hybrid | Recall in the top 100 | What breaking the brief into criteria adds. The funnel was tuned on the dev briefs, Hybrid hardly at all, and the page says so beside it |
| 3 | Adaptive review against the fixed review of the first 50, same order and same verdicts | R-precision | What reading past 50 people adds. On recall this would repeat comparison 1: a review inside the top 100 cannot change who is in it |
| 4 | Full funnel (DeepSeek) against Full funnel (Haiku), both with adaptive review | R-precision | Whether a different checker ranks better. DeepSeek V4.1 Flash also wrote the notes the checkers read, and the page says so beside it |

No other pair is tested.

For each comparison the page shows the mean of the 30 per-brief differences and an interval around it, from a paired
t over the briefs. Each interval is 98.75% wide rather than 95%, so that all four hold together at 95% (0.05 shared
four ways). A difference whose interval includes zero is reported as **not settled**; one whose interval lies wholly
above or below zero is **settled**. No p values are reported.

## What the numbers cannot say

- **Families.** The scores by family rest on five briefs each. They describe what happened and get no interval.
- **Independence.** The 30 briefs come in six families, each written to one pattern, so briefs of a family are not
  fully independent of each other. The intervals treat them as independent, and the page says so.
- **Tuning.** The funnel was tuned on ten dev briefs; the other pipelines were barely tuned. The page says so beside
  the results.

## After the run

Scores are published as they come, including when they are lower than on the dev briefs. Nothing is tuned afterwards.

## Changed before the test

On 17 December 2026, still before any pipeline in the comparisons had run on a test brief, the funnel's two lanes and its pool went from 500 people
deep to 1,000, and adaptive review's limit from 500 people to 1,000. The change came from a replay on the dev briefs
only (docs/tuning.md, "Lanes and pool 1,000 deep"); no test brief was run, printed or scored for it.

On 17 December 2026, also before any pipeline in the comparisons had run on a test brief, Keyword's scoring changed
from Postgres's built-in ranking (`ts_rank`) to BM25 with its default settings, to make the baseline stronger and
fairer ([pipelines.md](pipelines.md#keyword-the-legacy-baseline)). Hybrid and Hybrid + rerank use Keyword's ranking,
so they changed with it; Hybrid is in comparison 2. The funnels do not use Keyword. Keyword's five trial runs above
used the old ranking.

On 17 December 2026, also before any pipeline in the comparisons had run on a test brief, Vector went from a
compressed first pass, which scored in full only the 6,000 chunks nearest by the signs of their embeddings, to exact
scoring of every chunk ([pipelines.md](pipelines.md#vector)). Vector, Hybrid, Hybrid + rerank and the funnels use it,
so they changed with it.

On 17 December 2026, also before any pipeline in the comparisons had run on a test brief, comparison 4 changed. It
was Sonnet against Haiku, both checking the same first 50 people, on R-precision: whether the dearer model ranks
better. It is now Full funnel (DeepSeek) against Full funnel (Haiku), both with adaptive review, on R-precision:
whether a different checker ranks better. Two reasons. The stored judge check ([judge-check.md](judge-check.md)) had
already measured Sonnet's accuracy below both others' on people whose truth is known: Haiku 96.4%, Sonnet 93.0%,
DeepSeek V4.1 Flash 97.9%. And checking the first 50 people of each test brief on Sonnet would cost about $3.55.
DeepSeek V4.1 Flash also wrote the recruiter notes the checkers read, so it may find its own wording easier; who truly
matches comes from the hidden facts, not the notes, so the scoring is not circular. Each full funnel parses the brief
and retrieves on its own, so the two may review slightly different orders. There are still four comparisons, so each
interval stays 98.75% wide. Sonnet is in none of them, and a test run may leave it out with
`pnpm bench:complete --without-sonnet`.

Nothing else in this plan changed.

## What the run stores for this

- Every result: its scores, its top 100, and its R-precision.
- On the Haiku full funnel: recall by review depth, plus the scores of both reviews, `fixed` (the first 50 people of
  the same order, with the same verdicts) and `adaptive`. Each holds how many people it reviewed, recall in the top
  100, precision in the top 10 and 30, and R-precision. The row's own scores are those of the adaptive review.
- On the DeepSeek full funnel: its adaptive review's ranking, each person's verdicts, and its R-precision, worked out
  from its whole order as Haiku's is. Comparison 4 takes each full funnel's own row, both from adaptive review.
