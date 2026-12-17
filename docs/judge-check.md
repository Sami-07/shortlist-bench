# Judge check

How often each model is right when it judges a person against a criterion whose truth is known, apart from any
search. Three judges see the same pairs with the criteria check's own prompt: Haiku and Sonnet through the batch API
with the criteria check's settings (`CHECK_SETTINGS`: adaptive thinking at medium effort), and DeepSeek V4.1 Flash on
Hive, live, thinking at high effort. It is an extra row beside the pipelines, apart from any search; DeepSeek's
setting here is also the criteria check of Full funnel (DeepSeek) ([pipelines.md](pipelines.md#full-funnel)), and
nothing replaces Haiku in live search. Its results never change the criteria check's prompt or settings.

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

Jev 1.16 was scored on the same pairs afterwards, answering questions written for each search and combined in code,
with its own caveats ([jev-check.md](jev-check.md)); `pnpm judge --store` stores it with the three and compares every
pair of judges, which leaves the three's own rows as they were but for their comparison with Jev.

Cost comes from the ledger; latency, live calls only, so DeepSeek's alone. `pnpm judge --store` saves one row per judge
in `bench.judge_check` (migration 0014), which the site's login can read. It scores each saved run again from its
pairs and stores the current meaning and caveats, so a run saved before either changed need not be run again. A batch's state and results and every Hive
call are kept in `.checks/judge/<job>/`. Run again with the same arguments, a judge waits on its saved batch instead
of making another, and reads every answered Hive call instead of paying for it again; only a Hive call that got no
answer, such as one in flight when the run was killed, is made again. Each trial size is its own ledger job and
folder, so a trial of another size pays for its own calls and its cost is not mixed with another's.

**Stored result.** Over the 474 pairs, rounded, with each share's 95% interval:

| Judge | Accuracy | Near-misses let through | False passes | False fails | No verdict | Run |
| --- | --- | --- | --- | --- | --- | --- |
| DeepSeek V4.1 Flash, high effort, up to 12,000 thinking tokens | 98% (94% to 99%) | 3 of 80 (1% to 10%) | 4% (2% to 8%) | <1% (<1% to 3%) | 0 | live, median 4.5 s |
| Claude Haiku 5.5, adaptive thinking at medium effort | 96% (92% to 98%) | 2 of 80 (1% to 9%) | 2% (1% to 5%) | 5% (3% to 10%) | 0 | batch |
| Claude Sonnet 5.5, adaptive thinking at medium effort | 93% (88% to 96%) | 2 of 80 (1% to 9%) | 4% (2% to 8%) | 10% (6% to 16%) | 0 | batch |

The exact sign test over calls gives p = 0.33 for DeepSeek against Haiku, p = 0.0015 for DeepSeek against Sonnet and
p = 0.052 for Haiku against Sonnet. No winner is declared.

**Trial (2026-12-17), on the searches as they were then.** Haiku on 10 calls cost $0.0019, Sonnet on 3 $0.0072,
DeepSeek on 10 $0.0073. Projected for all 158 calls: Haiku about $0.03, Sonnet about $0.38, DeepSeek about $0.11, with
a median DeepSeek call of 5.8 seconds (90th percentile 15.2) and about two minutes for all its calls. A batch of 10 took
about seven minutes. The ledger reserves each batch's most before it starts, $0.29 for Haiku and $4.19 for Sonnet, so
their budgets must cover that, though both spend far less.
