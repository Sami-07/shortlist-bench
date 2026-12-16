# Tuning the funnel and its review

How the funnel's retrieval and the full funnel's criteria check were tuned, on the 10 dev briefs only. No
test brief was run, printed or scored. With ten briefs it is easy to fit noise, so a setting was kept only when it
helped in more than one family, stayed good around its value, and has a reason a recruiter or an engineer would
accept.

The dev briefs: family 1 is D1 and D2, family 2 D3 and D4, family 3 D5 and D6, family 4 D7, family 5 D8, family 6
D9 and D10. Their answer keys hold 23 to 74 people, 427 in all; every one fits in a top 100, so recall in the top 100
can reach 100% on every brief.

## How it was measured

Everything was scored offline from data saved once: each brief's criteria as run 12 parsed them, its query
embedding, the Keyword and Vector rankings 3,000 deep, both lanes' results, and the reranker's scores of everyone in
either lane. Replaying the lanes with run 12's settings gives back run 12's recall in the top 100 (71.3%) exactly.

To compare ways of reviewing, the Haiku criteria check was run once, by the batch API at half price, on everyone the
review modes below could reach: 1,202 checks beside run 12's 500, as deep as 340 people on the deepest brief. Every
page size and stop count was then replayed from those saved verdicts for free. Against the answer key the check made
30 false passes and 3 false fails in 1,702 verdicts. Where a replay reaches someone the deep check never read, that
person counts as failing; the tables say where that happened.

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

Each kept setting, and why:

- **Lanes and pool 500 deep.** Deeper lanes put more people both lanes found into the merge. Past 500 nothing was
  gained. The depth costs no extra scan: each lane reads the same rows and returns more of them.
- **Notes lane is Vector** (`vector_people`, 500 deep). Keyword's half of Hybrid added people who share the brief's
  words but not its meaning. Giving Keyword any weight in the lane did worse than none, at every depth tried.
- **Seats from notes.** A note such as "New job: VP Engineering at Wren Freight" is read as a current seat at that
  company when the brief has a must-have company detail the company's record can meet. It finds people whose newest
  job only a note gives (person 2891 for D7, 1955 for D9) and brought families 4 and 5 to 96-100%. Reading the
  note's text as the seat's title mattered: the company alone, with no function or level, did worse.
- **Structured lane weighs twice.** It matched the seat on the CRM's own fields; the notes lane found text of a
  similar meaning. Any weight from 1.5 to 3 did about as well; 2 sits in the middle. It helped families 2 and 6.
- **Past-search filter.** When a past search is a must-have, only people with a past-search line can meet it, and
  the firm's past searches are its own complete record. It helped one brief (D10, +8 points) and cannot hurt the
  others, which have no such must-have, so it was kept for its reason more than its score.

Tried and dropped:

- A merge constant other than 60: 200 did worse, smaller ones no better.
- A third lane of similarity over past-search lines only: +1.9 points at R@30, nothing at R@100 or R@300.
- **The reranker.** In the full funnel, reranking the top 100 before the check (fixed review of 50) gave P@10 97%
  and P@30 76.3%, against 99% and 74.3% in merged order: no clear gain, and worse in family 4 (P@10 80%). For Funnel
  retrieval alone, merged order gave P@10 79% and P@30 65.0%; reranking by the sentence 74% and 61.3%, by the
  parsed criteria 75% and 68.7%. Reranking 200 to 500 people raised R@100 by 3 to 4 points before any check, but in
  some families and not others. Reranking costs a paid call of about $0.003 and 1.5 s a search, so the funnel no
  longer reranks. What the rerank order adds over the merge order, on the dev set: nothing consistent. Adaptive
  review in rerank order reached R@100 88.8% against 94.6% in merged order, though in rerank order it reached
  some people the deep check never read.

## Reviewing: fixed against adaptive

The check reads the pool in the funnel's order. Fixed review checks the top 50 at once. Adaptive review checks pages
of 10, one page after another and the people of a page at the same time, and stops after a set number of pages in a
row in which nobody passes every must-have, or at 500. People who pass come first in the final ranking.

| Review | R@100 | P@10 | P@30 | People reviewed, mean / most | Briefs read past the deep check (people) |
| --- | --- | --- | --- | --- | --- |
| Fixed 30 | 82.0 | 98 | 65.0 | 30 / 30 | |
| Fixed 50 | 82.0 | 99 | 74.3 | 50 / 50 | |
| Fixed 100 | 82.0 | 99 | 85.0 | 100 / 100 | |
| Adaptive, pages of 10, stop after 1 empty page | 82.0 | 99 | 78.0 | 77 / 100 | |
| Adaptive, pages of 10, stop after 2 | 90.0 | 99 | 88.0 | 125 / 290 | |
| **Adaptive, pages of 10, stop after 3** | 94.6 | 99 | 89.3 | 164 / 400 | D4 (59) |
| Adaptive, pages of 10, stop after 5 | 94.6 | 99 | 89.3 | 188 / 420 | all (up to 78 each) |
| Adaptive, pages of 5, stop after 5 | 94.6 | 99 | 89.3 | 152 / 360 | D4 (20) |
| Adaptive, pages of 20, stop after 1 | 91.2 | 99 | 89.3 | 136 / 300 | |
| Adaptive, pages of 20, stop after 2 | 94.6 | 99 | 89.3 | 184 / 420 | most |

A review inside the funnel's top 100 cannot change who is in the top 100: it only moves people up. So fixed review
leaves R@100 at the pool's 82.0% at any depth up to 100, and only a review past 100 people raises it. Adaptive review
does that on the broad briefs, where right people keep passing page after page, and stops early on narrow ones.

Adaptive review with pages of 10 and 3 empty pages (30 people in a row who all fail) is flat from 3 to 5 empty pages
and across page sizes of 5 to 20. Against fixed review at the same accuracy it is the cheaper: in the replay fixed
review reached 94.6% only at 300 people per brief (87.3% at 150, 89.5% at 200), where adaptive reviews 164 on
average. That is not proven, as the deep check did not read everyone fixed 150 to 300 would reach, but it read past
where adaptive stopped, after 30 people in a row had failed. Against fixed 50, the default before, it is far more accurate but reviews three
times as many people.

By family (R@100 / P@10 / P@30, in %; run 12 is the live run, the others are replays on the saved verdicts):

| Family | Briefs | Run 12 | Fixed 50, tuned retrieval | Adaptive 10 x 3, tuned retrieval | Adaptive: people reviewed |
| --- | --- | --- | --- | --- | --- |
| 1 | D1, D2 | 100 / 100 / 83 | 100 / 100 / 88 | 100 / 100 / 88 | 85 |
| 2 | D3, D4 | 38 / 75 / 37 | 56 / 95 / 43 | 85 / 95 / 70 | 280 |
| 3 | D5, D6 | 52 / 100 / 70 | 56 / 100 / 55 | 90 / 100 / 100 | 235 |
| 4 | D7 | 90 / 80 / 73 | 100 / 100 / 100 | 100 / 100 / 100 | 110 |
| 5 | D8 | 85 / 100 / 87 | 96 / 100 / 100 | 96 / 100 / 100 | 100 |
| 6 | D9, D10 | 79 / 100 / 72 | 100 / 100 / 85 | 100 / 100 / 88 | 115 |
| All | | 71 / 93 / 68 | 82 / 99 / 74 | 95 / 99 / 89 | 164 |

Fixed 50 lowers P@30 in family 3 (70% to 55%): its briefs have more right people than the top 50 holds, and the
tuned pool puts some of them lower.

### Latency and cost

Simulated from the 478 Haiku checks of run 12 (median 3.6 s, 90th percentile 5.4 s, slowest 11.5 s), the check's
time per search:

| Review | People checked | Check time | Haiku cost, live |
| --- | --- | --- | --- |
| Fixed 50, 20 at once | 50 | 13 s | about $0.025 |
| Adaptive 10 x 3, a page at a time | 164 | 103 s | about $0.082 |
| Adaptive 10 x 3, next page started early | 174 | 55 s | about $0.087 |
| Adaptive 10 x 2, a page at a time | 125 | 79 s | about $0.063 |

A page waits for its slowest check, so a page at a time costs about one slow check per 10 people. Starting the next
page while one is still out (two pages in flight) halves the time for one extra page per search, about 6% more
checks. It would be worth it if adaptive review served live searches; it is not built, as adaptive is not the
default.

### The choice

Adaptive review is the default only if it is at least as accurate as fixed and cheaper. It is far more accurate than
fixed 50 but not cheaper, and a live visitor would wait about 1.5 to 2 minutes for its check (live search stops at 90
s). **Fixed 50 stays the default.** Adaptive (pages of 10, 3 empty pages, up to 500) is built, tuned and chosen with
`pnpm bench --review adaptive`. It is the better choice wherever recall matters more than waiting.

## One threshold for every search

Two pre-filters were tried on the pool, from saved data: drop everyone whose best chunk's similarity to the query is
under a value, or whose reranker score is.

| Pre-filter | Pool removed | Answer key kept, by family 1-6 | Fixed 50: R@100 / P@30 | Adaptive 10 x 3: R@100 / reviewed |
| --- | --- | --- | --- | --- |
| None | 0% | 100 / 100 / 100 / 100 / 100 / 100 | 82.0 / 74.3 | 94.6 / 164 |
| Similarity 0.45 | 18% | 100 / 93 / 100 / 100 / 100 / 94 | 80.7 / 73.7 | 92.6 / 161 |
| Similarity 0.50 | 36% | 89 / 76 / 97 / 95 / 100 / 75 | 72.8 / 69.0 | 83.5 / 144 |
| Rerank score 0.4 | 13% | 100 in every family | 82.5 / 74.7 | 95.7 / 168 |
| Rerank score 0.5 | 31% | 100 / 100 / 90 / 100 / 98 / 100 | 83.7 / 75.3 | 93.5 / 147 |
| Rerank score 0.6 | 49% | 100 / 97 / 73 / 98 / 94 / 95 | 81.9 / 79.0 | 88.7 / 129 |

No one value works for every family. Similarity is on a different scale for each brief: the answer key's median is
0.49 on D3 and 0.68 on D5, so a value that removes much on one brief removes right people on another. A rerank score
of 0.4 removes 13% of the pool and loses nobody, but saves nothing: the people it removes sit where the review never
reached, and it needs the whole pool reranked, a paid call of 500 records. Higher values lose right people in family
3 first. Neither threshold is used.

## The live check

Run 13 ran the chosen full funnel live on Haiku on the dev briefs (not published), against run 12, the same pipeline
before tuning:

| Run | R@100 | P@10 | P@30 | Latency, mean | Cost per search |
| --- | --- | --- | --- | --- | --- |
| 12, before | 71.3 | 93 | 68.3 | 31.4 s | $0.028 |
| 13, tuned retrieval, fixed 50 | 82.0 | 99 | 74.3 | 22.2 s | $0.024 |

Its scores are the replay's to the decimal. Its latency is not a fair comparison: the database ran slowly that night
for every builder (retrieval took 3 to 21 s a search). What can be counted instead: the search makes one paid call
fewer (no rerank), so one step of paid calls before the check (parsing and the embedding, side by side) rather than two, and it checks the same 50 people.
