# Jev check

Jev 1.16 (`jev-1.16.0`) is TypeSafe's small decision model: it reads one person's record as JSON and answers each
question alone with the chance that the answer is yes. It gives no quote from the record, so a yes cannot be checked
against one. Two things were measured, after the main test: Jev on the judge check's 474 pairs
([judge-check.md](judge-check.md)), and Jev on everyone the Haiku full funnel's check read in the 30 test searches of the
published run (run 25). Code: `src/lib/jev.ts`, the question-writing prompt `src/lib/jev-prompt.ts`, the script
`scripts/jev-check.ts` (`pnpm jev`).

**The set-up.** Jev never sees a search. For each search, Claude Sonnet 5.5 (adaptive thinking at high effort) wrote
yes-or-no questions from the sentence and its criteria: one per job criterion other than years, asked of each job
(`jobs[{i}]`), and one per criterion not about a job, asked of the whole record. The questions were read against each
search and frozen before any Jev call: `src/lib/jev-questions-judge.json` and `src/lib/jev-questions-test.json`.
`readStates` builds each person's state from the visible record only: the profile's jobs with their companies' CRM
records, a job for each company a note names that the profile lacks (the funnel's own rule for note jobs), the notes
and the past-search lines. Job years stay in code. Code then:

- compares each job's years with a years criterion (`yearsMeet`, as `seatMeets` does with the hidden facts);
- counts an answer of 0.5 or more as yes;
- accepts a person when one single job meets every must-have job criterion and every other must-have is a yes
  (`accepts`);
- for the judge check, judges each criterion against the job that meets every must-have job criterion, or, when none
  does, the jobs that meet the most, where a criterion those closest jobs disagree on fails (`verdicts`).

So a Jev row scores that whole set-up, not Jev alone. As a control, Claude Haiku 5.5 (the criteria check's settings)
answered the same questions about the same states, its yes or no combined by the same code.

**Requests.** Each request also holds one grouped question per job joining its job criteria (`b_j<job>`), as the
requests behind the published numbers did. Each question is answered alone, so it changes no other answer, and it is
never scored. A saved Jev reply keeps the hash of its request; scoring rebuilds every request and stops if one differs,
so the published numbers come from exactly the requests this code builds. Haiku's saved replies have no such hash.

**Two prompts.** The 474's questions were written with an earlier version of the prompt that also held hints learned
from earlier mistakes; the 30 searches' questions with the version kept here, which leaves them out. Both question
sets are frozen in the repo, so both numbers reproduce from them without the earlier prompt.

**Judge check result.** Over the 474 pairs: Jev 467 right, 0 of 236 wrongly yes, 7 of 238 wrongly no, 0 of 80
near-misses let through, no call without an answer, median 0.3 s a call, $0.0069 for all 158 calls. Haiku given the
same questions: 461 right, 0 wrongly yes, 13 wrongly no; the sign test against Jev gives p = 0.13. Against the stored
judges: p = 0.61 against DeepSeek V4.1 Flash, 0.021 against Haiku, below 0.001 against Sonnet. Its caveats are
`JEV_CHECK_CAVEATS` in `src/lib/judge-score.ts`, stored with its row.

**Test searches.** On run 25's 30 test searches, the 5,023 people Haiku's check read, with the criteria Haiku's method
read from each sentence, so Jev shares its misreadings: Jev accepted 1,202, 212 wrongly (170 and 39 in the two
searches whose sentence was misread, 3 elsewhere), turned down 44 of the 1,034 right people it read, and accepted
nobody wrongly in 26 searches. Haiku's check, on the same people: 1,291, 286, 29 and 17. This is not a search method
and not one of the planned comparisons, so it is not in the method table, its charts or any recall, precision or time
figure. Its totals, counted by `tallyAccepted` like a full funnel's, are saved in the run's settings as
`jev: { pipeline, totals, wrongBySearch }`, apart from `accepted`; scoring checks Haiku's totals here equal those saved
in `accepted`, so both are over the same people.

**Commands.** Replies are kept in `.checks/jev/<set>-<model>/<search>-<person>.json`; a saved answer to the same request
is never paid for again. Every paid call goes through the spend ledger (provider `typesafe` for Jev).

| Command | What it does |
| --- | --- |
| `pnpm jev --questions judge\|test --budget D [--run N]` | Sonnet writes each search's questions into `.checks/jev/questions-<set>.json`, to read and freeze by hand |
| `pnpm jev --ask jev\|haiku --set judge\|test --budget D [--run N]` | Asks Jev, or Haiku on the judge set, about every person |
| `pnpm jev --score --run N` | Free. Scores the saved replies, writes `.checks/judge/judge-jev.json` for `pnpm judge --store` and `.checks/jev/test-totals.json` |
| `pnpm jev --store --run N` | Free. Saves Jev's totals on run N's test searches in that run's settings |

`TYPESAFE_API_KEY` is needed only to ask Jev. Its price is in `src/lib/prices.ts`.
