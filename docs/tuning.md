# Tuning the funnel and its review

How the funnel's retrieval and the full funnel's criteria check were tuned, on the 10 dev briefs only. No
test brief was run, printed or scored. With ten briefs it is easy to fit noise, so a setting was kept only when it
helped in more than one family, stayed good around its value, and has a reason a recruiter or an engineer would
accept.

The dev briefs: family 1 is D1 and D2, family 2 D3 and D4, family 3 D5 and D6, family 4 D7, family 5 D8, family 6
D9 and D10. Their answer keys hold 23 to 74 people, 427 in all; every one fits in a top 100, so recall in the top 100
can reach 100% on every brief.

## What the test briefs touched

The parser's first prompt was written by someone who had read the test briefs too. Its three clauses not traceable to
a dev brief were cut before the parser ran on any test brief. The criteria check's rules came from its mistakes on the
dev briefs; one example in its prompt used a test brief's years and was changed before the check ran on any test brief.

## How it was measured

Everything was scored offline from data saved once: each brief's criteria as run 12 parsed them, its query
embedding, the Keyword and Vector rankings 3,000 deep, both lanes' results, and the reranker's scores of everyone in
either lane. Replaying the lanes with run 12's settings gives back run 12's recall in the top 100 (71.3%) exactly.

To compare ways of reviewing, the Haiku criteria check was run by the batch API at half price on everyone the
review modes below could reach: first 1,202 checks beside run 12's 500, then 446 more for the people that adaptive
review with 3 to 5 empty pages still reached unread, 2,148 verdicts in all and up to 513 people on one brief (D4).
Every page size and stop count was then replayed from those saved verdicts for free. Against the answer key the check
made 40 false passes and 3 false fails in 2,148 verdicts.

A replay that reaches someone the check never read counts that person as failing: the review goes on as if they did
not pass, and they keep their place in the funnel's order. That can only lower a row: it loses a right person who
would have passed, and it can end an adaptive review early. Every table below uses that rule and says which rows
reached anyone unread; a row with no such note is measured in full. Brackets give the same row with the unread
filled from the answer key instead, as if the check were always right, where that differs. All review tables use
the funnel's order as the code builds it, with the note rule below.

## Retrieval: what changed, step by step

Recall of the answer key in the merged pool, before any check (R@k: share found in the pool's first k):

| Step | R@50 | R@100 | R@300 | R@500 | R@100 by family 1 / 2 / 3 / 4 / 5 / 6 |
| --- | --- | --- | --- | --- | --- |
| Run 12's funnel: Hybrid notes lane, lanes 200 deep, equal weights | 53.3 | 71.3 | 87.0 | 87.7 | 100 / 38 / 52 / 90 / 85 / 79 |
| Lanes 500 deep | 57.4 | 72.8 | 90.5 | 95.2 | 100 / 45 / 56 / 90 / 85 / 75 |
| Notes lane: Vector instead of Hybrid | 58.5 | 74.1 | 91.9 | 94.2 | 100 / 50 / 56 / 88 / 85 / 78 |
| Seats from notes in the structured lane | 57.3 | 77.2 | 95.7 | 97.8 | 100 / 50 / 56 / 100 / 96 / 82 |
| Structured lane weighs twice in the merge | 65.7 | 81.2 | 96.5 | 97.4 | 100 / 56 / 56 / 100 / 96 / 96 |
| A past-search must-have keeps only people with a past search | 67.8 | 82.0 | 96.5 | 97.5 | 100 / 56 / 56 / 100 / 96 / 100 |
| As the code runs it (filter after the merge) and with the note rule below | 69.0 | 82.0 | 96.5 | 97.4 | 100 / 56 / 56 / 100 / 96 / 100 |

The rows above replay the lanes with the past-search filter applied to each lane before the merge; the code merges
first, kept the top 500 then (1,000 now, see "Lanes and pool 1,000 deep" below) and then filters, so its pool was
smaller on D6 (363 people) and D10 (121). Recall in the
top 100 is the same on every brief either way; the review tables below use the code's order.

Each kept setting, and why:

- **Lanes and pool 500 deep**, raised to 1,000 later (see "Lanes and pool 1,000 deep" below). Deeper lanes put more
  people both lanes found into the merge. Past 500 the table's recall in the top 100 gained nothing, but adaptive
  review reads past 100, and with lanes 1,000 deep it reached 8 more right people and found 3 more. The depth costs
  no extra scan: each lane reads the same rows and returns more of them.
- **Notes lane is Vector** (`vector_people`). Keyword's half of Hybrid added people who share the brief's
  words but not its meaning. Giving Keyword any weight in the lane did worse than none, at every depth tried.
- **Seats from notes.** A note such as "New job: VP Engineering at Wren Freight" is read as a current seat at that
  company when the brief has a must-have company detail the company's record can meet. It finds people whose newest
  job only a note gives (person 2891 for D7, 1955 for D9) and brought families 4 and 5 to 96-100%. Reading the
  note's text as the seat's title mattered: the company alone, with no function or level, did worse. Across the
  firm, 4,341 notes name a company outside the person's work history. Sorted by their wording, they are of two kinds
  only: a job the person holds now, and one of the firm's past searches, run for that company as its client (offers
  turned down included). Jobs left and past employers are in the work history, which already gives no note seat. So
  a company that one of the person's own past-search lines names, in a search they were not placed in, gives no
  seat. That rule dropped 1,367 notes, every one about such a search, and kept every note about a job held now,
  including those about a search that placed the person, who holds that job. It comes
  from the firm's own records, not from any brief, and was checked on the dev briefs only: pool R@100 stays 82.0,
  R@50 goes from 67.8 to 69.0, fixed 50's P@30 from 74.3 to 74.7, and no answer-key person scores lower in the lane.
  Names are matched as whole words; no company's name lies inside another's in this firm.
- **Structured lane weighs twice.** It matched the seat on the CRM's own fields; the notes lane found text of a
  similar meaning. Any weight from 1.5 to 3 did about as well; 2 sits in the middle. It helped families 2 and 6.
- **Past-search filter.** When a past search is a must-have, only people with a past-search line can meet it, and
  the firm's past searches are its own complete record. Three dev briefs have such a must-have: D5, D6 and D10. It
  raised D10's R@100 by 8 points and left D5's and D6's recall at every depth unchanged, since their right people
  all have past-search lines anyway; it shrank D6's pool from 500 to 363. It was kept for its reason more than its
  score. A search for people the firm never had in a past search ("never contacted by us") is parsed as `other`,
  not as a past search, so the filter never applies to it.

Tried and dropped:

- A merge constant other than 60: 200 did worse, smaller ones no better.
- A third lane of similarity over past-search lines only: +1.9 points at R@30, nothing at R@100 or R@300.
- **The reranker.** In the full funnel with fixed review of 50, on the tuned pool, reranking the top 100 before
  the check gave P@10 97% and P@30 76.3%, against 99% and 74.3% in merged order. It did better at P@30 in families
  2 and 3 (58 and 67% against 43 and 55%) and worse in family 4 (P@10 80% against 100%, P@30 77% against 100%). On
  ten briefs, gaps of 2 points at P@10 and P@30 are within noise. What decides it is who the check reads: of the 50
  people checked, 271 across the ten briefs are in the answer key in merged order, 254 after reranking 100 and 234
  after reranking 500. Reranking deeper also lowers recall before any check on this pool: R@100 79.3% after
  reranking 200 and 74.3% after 500, against 82.0% merged. (On run 12's pool it had raised R@100, from 71.3% to
  73.4% and 73.6%.) For Funnel retrieval alone, merged order gave P@10 79% and P@30 65.0%; reranking by the
  sentence 74% and 61.3%, by the parsed criteria 75% and 68.7%. Reranking costs a paid call of about $0.003 and
  1.5 s a search, so the funnel no longer reranks.

## Reviewing: fixed against adaptive

The check reads the pool in the funnel's order. Fixed review checks the top 50 at once. Adaptive review checks pages
of 10, one page after another and the people of a page at the same time, and stops once the people of a set number
of pages in a row, all judged, fail a must-have, or at 500 (1,000 since the change below). People who pass come
first in the final ranking. The tables here were measured with the limit at 500.

| Review | R@100 | P@10 | P@30 | People reviewed, mean / most | Briefs that reached people unread (most on one) |
| --- | --- | --- | --- | --- | --- |
| Fixed 30 | 82.0 | 98 | 67.3 | 30 / 30 | |
| Fixed 50 | 82.0 | 99 | 74.7 | 50 / 50 | |
| Fixed 100 | 82.0 | 99 | 85.0 | 100 / 100 | |
| Fixed 150 | 87.5 | 99 | 89.3 | 147 / 150 | 5 (48) |
| Fixed 200 | 90.3 | 99 | 89.3 | 192 / 200 | 6 (95) |
| Fixed 250 | 94.8 [95.5] | 99 | 89.3 [90.0] | 237 / 250 | 6 (143) |
| Fixed 300 | 95.7 [96.5] | 99 | 89.3 [90.0] | 282 / 300 | 7 (192) |
| Adaptive, pages of 10, stop after 1 empty page | 82.0 | 99 | 78.3 | 73 / 100 | |
| Adaptive, pages of 10, stop after 2 | 90.0 | 99 | 87.7 | 118 / 290 | |
| Adaptive, pages of 10, stop after 3 | 94.6 | 99 | 89.3 | 165 / 440 | |
| **Adaptive, pages of 10, stop after 4** | 96.5 | 99 | 89.3 | 189 / 450 | |
| Adaptive, pages of 10, stop after 5 | 96.6 | 99 | 89.3 | 213 / 500 | 4 (63) |
| Adaptive, pages of 10, stop after 6 | 96.6 | 99 | 89.3 | 220 / 500 | 6 (73) |
| Adaptive, pages of 5, stop after 5 | 94.6 | 99 | 89.0 | 154 / 435 | |
| Adaptive, pages of 5, stop after 6 | 94.6 | 99 | 89.3 | 162 / 440 | |
| Adaptive, pages of 20, stop after 1 | 91.2 | 99 | 89.0 | 128 / 300 | |
| Adaptive, pages of 20, stop after 2 | 96.5 | 99 | 89.3 | 204 / 500 | 2 (53) |

A review inside the funnel's top 100 cannot change who is in the top 100: it only moves people up. So fixed review
leaves R@100 at the pool's 82.0% at any depth up to 100, and only a review past 100 people raises it. Adaptive review
does that on the broad briefs, where right people keep passing page after page, and stops early on narrow ones.

**Four empty pages.** The ticket started from five. Going from 3 empty pages to 4 raised R@100 from 94.6% to 96.5%
(D5 from 90.9% to 100%, D6 from 89.2% to 98.6%) for 24 more people a brief. Going from 4 to 5 added 0.1 point (one
person on D8) for 24 more again, and 6 added nothing, with or without the answer key for the unread. So an adaptive
review stops once 40 people judged in a row fail. Pages of 5 or 20 did no better for the people they reviewed.

Fixed review matches adaptive only far deeper: about 300 people a brief to reach 4 pages' 96.5% (95.7%, or 96.5%
with the answer key, at 300), and about 250 to reach 3 pages' 94.6% (90.3% at 200, 94.8% at 250), where adaptive
reviews 189 and 165 on average.

By family (R@100 / P@10 / P@30, in %; run 12 is the live run, the others are replays on the saved verdicts):

| Family | Briefs | Run 12 | Fixed 50, tuned retrieval | Adaptive 10 x 4, tuned retrieval | Adaptive: people reviewed |
| --- | --- | --- | --- | --- | --- |
| 1 | D1, D2 | 100 / 100 / 83 | 100 / 100 / 88 | 100 / 100 / 88 | 95 |
| 2 | D3, D4 | 38 / 75 / 37 | 56 / 95 / 43 | 85 / 95 / 70 | 310 |
| 3 | D5, D6 | 52 / 100 / 70 | 56 / 100 / 55 | 99 / 100 / 100 | 317 |
| 4 | D7 | 90 / 80 / 73 | 100 / 100 / 100 | 100 / 100 / 100 | 110 |
| 5 | D8 | 85 / 100 / 87 | 96 / 100 / 100 | 96 / 100 / 100 | 100 |
| 6 | D9, D10 | 79 / 100 / 72 | 100 / 100 / 87 | 100 / 100 / 88 | 120 |
| All | | 71 / 93 / 68 | 82 / 99 / 75 | 96.5 / 99 / 89 | 189 |

Fixed 50 lowers P@30 in family 3 (70% to 55%): its briefs have more right people than the top 50 holds, and the
tuned pool puts some of them lower.

### Latency and cost

Simulated from the 478 Haiku checks of run 12 (median 3.6 s, 90th percentile 5.4 s, slowest 11.5 s), the check's
time per search, and its cost at run 13's measured $0.000466 a Haiku check:

| Review | People checked | Check time | Haiku cost of the checks, live |
| --- | --- | --- | --- |
| Fixed 50, 20 at once | 50 | 13 s | about $0.023 |
| Adaptive 10 x 3, a page at a time | 165 | 105 s | about $0.077 |
| **Adaptive 10 x 4, a page at a time** | 189 | 120 s | about $0.088 |
| Adaptive 10 x 5, a page at a time | 213 | 136 s | about $0.099 |

A page waits for its slowest check, so a page at a time costs about one slow check per 10 people. Before its first
call an adaptive search also reads the records of everyone it can reach, up to 1,000. It reserves each page in the
spend ledger, at the most its checks could cost, before paying for any of them, and settles it at the real cost
before reserving the next (a page of 10 reserves at least $0.034 on Haiku, more for longer records). A budget or cap
that runs out part way stops the search before the page it cannot cover. Until the limit went to 1,000 a search
reserved its whole review up front (for 500 people, at least $1.70 on Haiku); for 1,000 that would hold at least
$3.35 for a search expected to cost about $0.10.

### The choice

The ticket's rule compared adaptive review with fixed 50, the review live search runs: adaptive would become the
default only if it was at least as accurate and cheaper. It is far more accurate than fixed 50 (R@100 96.5% against
82.0%, P@30 89.3% against 74.7%) but not cheaper: it checks nearly four times as many people, about $0.09 a search on
Haiku against $0.024, and its check takes about 2 minutes against 13 s.

**The owner chose adaptive as the benchmark's main version of the full funnel**, because it is far more accurate,
though it costs nearly four times as much. `pnpm bench` reviews adaptively unless given `--review fixed`, and a
resumed run keeps the review it started with. **Live search stays on fixed 50**, so a visitor waits seconds rather
than minutes (live search stops at 90 s) and its daily limit covers more searches; it and the stored examples ask
for the fixed review by name. Adaptive does not run on Sonnet: 1,000 Sonnet checks could cost at least $47, past the
account's $15 Anthropic cap, so a run refuses it before it starts.

Projected for the 30 test briefs, checks only, from run 13's Haiku checks (Sonnet is priced at Haiku's token counts,
so it is an estimate, and likely high: Sonnet's longest measured reply was 692 tokens):

| Review | Checks | Haiku, live | Sonnet, live | Sonnet, batch |
| --- | --- | --- | --- | --- |
| Fixed 50 | 1,500 | about $0.70 | about $14 | about $7 |
| Adaptive 10 x 4 | about 5,700 (189 a brief, as on the dev briefs) | about $2.60 | about $52: refused | |

## Lanes and pool 1,000 deep

Asked what happens to a right person ranked below the 500 people a search could reach, the funnel was replayed on the
dev briefs with each brief's stored criteria (run 15's parse) and its query embedding. **A perfect check stood in for
the model**: everyone in the answer key passes and no one else does, so these figures show what the search and the
stopping rule can reach, not what Haiku would find. The review is the code's adaptive rule: pages of 10, stopping
once 40 people in a row fail, or at the limit.

| Lanes and pool, review limit | Right people in reach, of 427 | Found | People read a brief, mean | Share found, mean | Worst brief |
| --- | --- | --- | --- | --- | --- |
| 500 (before) | 418 | 414 | 169 | 96.2% | 76.9% |
| **1,000 (now)** | 426 | 417 | 177 | 97.1% | 84.6% |
| 2,000 | 426 | 417 | 176 | 97.1% | 84.6% |
| 5,000 or 20,000 | 427 | 417 | 178 | 97.1% | 84.6% |

Of the nine right people outside the 500 pool, five rank inside the top 400 once each lane looks deeper before the
merge: the cut that lost them was on each lane, not only on the pool. At 1,000 the review reaches all but one right
person and finds three more, for 8 more people read a brief; deeper lanes find nobody more, as the stopping rule ends
every review long before its limit. No brief's review reached 1,000 in the replay. When a review does stop at its limit
with people still passing, the search saves that, and the Misses page says more people may match.

The deeper lanes cost the funnel no noticeable time: over the ten briefs, the funnel alone (both lanes and the merge,
with parsing and the embedding left out) took a median of 677 ms at 500 against 600 ms at 1,000 in one session of 30
searches each, and 741 ms against 826 ms in another of 50, the database's own swings being larger than either gap.
Live search reads a fixed 50, so its check is unchanged.

The figures in the tables above were measured with lanes, pool and limit at 500.

## BM25 and exact Vector

On 17 December 2026 Keyword's ranking went from `ts_rank` to BM25, and then Vector from a compressed first pass to
scoring every chunk. The baselines on the dev briefs before and after (means over the ten briefs, not published):

| Pipeline | R@100, `ts_rank` (run 15) | R@100, BM25 (run 17) | R@100, BM25 and exact Vector (run 18) | P@10, run 15 / 17 / 18 | P@30, run 15 / 17 / 18 |
| --- | --- | --- | --- | --- | --- |
| Keyword | 30.1 | 40.5 | 40.5 | 28 / 49 / 49 | 22.0 / 35.7 / 35.7 |
| Vector | 52.0 | 52.0 | 52.0 | 54 / 54 / 54 | 38.0 / 38.0 / 38.0 |
| Hybrid | 46.8 | 52.1 | 52.1 | 47 / 56 / 56 | 34.7 / 42.3 / 42.3 |
| Hybrid + rerank | 46.8 | 52.1 | 52.1 | 62 / 62 / 62 | 44.0 / 45.7 / 45.7 |

BM25 raised Keyword's recall on 4 briefs, left it on 2 and lowered it on 4. Exact Vector changed no score: every
brief's top 100 people stayed the same, and 840 to 999 of their top 1,000.

With a stronger Keyword, the funnel's own retrieval was tried with it again. Lanes and pool are 1,000 deep, and the
structured lane weighs 2 and Vector 1, as now. The last two columns replay adaptive review with a check that is always
right, so they compare the rows and are not scores the funnel reached:

| Funnel's retrieval | R@100 | P@30 | Answer key found by review, of 427 | People reviewed, mean |
| --- | --- | --- | --- | --- |
| **Structured and Vector (kept)** | 83.1 | 68.7 | 418 | 181 |
| BM25 as a third list, weight 0.25 | 83.8 | 68.0 | 416 | 175 |
| BM25 as a third list, weight 0.5 | 84.8 | 69.3 | 408 | 159 |
| BM25 as a third list, weight 1 | 82.8 | 66.3 | 415 | 200 |
| Hybrid in place of Vector | 83.9 | 70.0 | 417 | 190 |
| BM25 in place of Vector | 76.3 | 69.0 | not replayed | not replayed |

Before review BM25 adds at most 1.7 points, helping D5 and D6 and hurting D3. After review no row finds more people
than the funnel as it is, so BM25 stays out of it.

## One threshold for every search

Two pre-filters were tried on the pool, from saved data: drop everyone whose best chunk's similarity to the query is
under a value, or whose reranker score is. Unread people count as failing, as above.

| Pre-filter | Pool removed | Answer key kept, by family 1-6 | Fixed 50: R@100 / P@30 | Adaptive 10 x 4: R@100 / reviewed | People reached unread |
| --- | --- | --- | --- | --- | --- |
| None | 0% | 100 in every family | 82.0 / 74.7 | 96.5 / 189 | 0 |
| Similarity 0.45 | 13% | 100 / 93 / 100 / 100 / 100 / 94 | 80.7 / 73.7 | 94.4 / 185 | 6 |
| Similarity 0.50 | 31% | 89 / 76 / 97 / 95 / 100 / 75 | 72.8 / 69.0 | 84.8 / 169 | 139 |
| Rerank score 0.4 | 9% | 100 in every family | 82.5 / 75.0 | 96.5 / 183 | 14 |
| Rerank score 0.5 | 25% | 100 / 100 / 90 / 100 / 98 / 100 | 83.7 / 75.7 | 94.2 [95.0] / 164 | 32 |
| Rerank score 0.6 | 45% | 100 / 97 / 73 / 98 / 94 / 95 | 81.8 / 79.3 | 88.7 [89.4] / 151 | 192 |

No one value works for every family. Similarity is on a different scale for each brief: the answer key's median is
0.49 on D3 and 0.68 on D5, so a value that removes much on one brief removes right people on another. A rerank score
of 0.4 removes 9% of the pool and loses nobody, but saves little: adaptive review checks 183 people instead of 189,
since the people it removes sit where the review rarely reaches, and it needs the whole pool reranked, a paid call of
500 records (1,000 now). Higher values lose right people in family 3 first. Neither threshold is used.

## The live check

Run 13 ran the full funnel live on Haiku on the dev briefs (not published), with fixed review of 50 and before the
note rule and the past-search parsing rule above, against run 12, the same pipeline before tuning:

| Run | R@100 | P@10 | P@30 | Latency, mean | Cost per search |
| --- | --- | --- | --- | --- | --- |
| 12, before | 71.3 | 93 | 68.3 | 31.4 s | $0.028 |
| 13, tuned retrieval, fixed 50 | 82.0 | 99 | 74.3 | 22.2 s | $0.024 |

It matches the replay of the same code in the means, not in every family: its R@100 is the replay's on every brief,
but its live verdicts differed from the saved ones on a few people, so its P@30 is 53.4% in family 3 against the
replay's 55.0%, and 86.7% in family 6 against 85.0%. Its latency is not a fair comparison: the database ran slowly
that night for every builder (retrieval took 3 to 21 s a search). What can be counted instead: the search makes one
paid call fewer (no rerank), so one step of paid calls before the check (parsing and the embedding, side by side)
rather than two, and it checks the same 50 people.
