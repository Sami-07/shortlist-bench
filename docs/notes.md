# Recruiter notes

How each person's notes are planned, written by a model, checked and stored. The job is `pnpm notes`
(`src/lib/notes-job.ts`; start at `notesFor`, which tells one person's whole story).

## Notes are planned before they are written

Each person has 2 to 4 recruiter notes or call summaries, and the hidden
facts store which facts each will carry and when it was written: recent notes carry availability, pay, the seat wanted
next, relocation, the newest seat when the profile is stale with the new employer's missing details in that same
note, and the current employer's details the CRM lacks; older notes carry a past seat, with that employer's missing
funding stage or ownership, or a candidacy from their year. Only company details some brief tests are given. No note carries a fact from after its date. Between them, the visible record
and the planned notes give evidence for every hidden fact a brief can test, and a test reads every person's facts back
from them to prove it.

## Notes are written by a model, and only from their plan

`pnpm notes` makes one call per person to DeepSeek V4.1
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
notes. All 60,555 notes of the firm cost $11.52 to write. The prompt never holds the briefs,
the answer keys, who was planted, or any fact the plan does not give that note. `--sample` writes 200 people chosen to
cover every development brief's matches and near-misses (`notesSample` in `src/lib/notes-job.ts`). The database
never records why a person was chosen, but until everyone has notes, the people who have them are the sample. When a
run has covered every person, its last step stores all note chunks again, unchanged and in person order, so their ids
no longer show who was written first.

Each note is stored once, as a `note` chunk: a context line (name, current title, kind, date), then the note.

## Every reply is checked before it is kept

First its shape and length, then a word scan (`src/lib/notes-scan.ts`)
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

## Safe to stop and run again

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

## Measuring the blind reading

`pnpm notes:eval --budget D` runs the reading, and the word scan, over a fixed set of
notes whose errors are known (`scripts/notes-reading-cases.ts`: 130 with an error, 96 the writer made in earlier runs
and 34 planted, and 44 that are right) and reports how many errors each catches and how many right notes each rejects.
The set is never in the prompt. Readings are kept on disk by the note's text. On 2026-12-16, with places read in the
note's own words, the reading alone caught 76 of the 130 errors (58.5%) and the reading with the word scan 126
(96.9%), as before; each rejected 1 of the 44 right notes (2.3%), against 3 before. With `--haiku` the same set
measures the spot check: it caught 67 of the 68 notes with a wrong, lost or added fact (98.5%) and flagged 7 of the
44 right ones (15.9%). The errors include wording faults, such as saying how a fact was said, ending on the call or the note,
labelled fields, a lowercased name, or a sentence a reader cannot follow.

## Every tested fact has evidence

The firm's own tests show that the visible record and the note plan together
carry every hidden fact a brief can test, and a note the job accepts was read back by the blind reading with every
planned fact found. Acceptance does not cover whether a person has accepted notes at all, whether they are stored as
accepted, or which version of the checks accepted them: the reading and its comparison changed during the sample runs
under the same prompt. `pnpm notes:evidence` checks those for everyone in a dev or test answer key: each tested fact
must come from the CRM's own fields or from an accepted note for the person's current facts, stored as accepted,
whose saved reading, compared with its plan again for lost facts only, holds every planned fact. It does not check
that the blind reading itself was right; the spot check measures that.

## A second opinion on a sample

`pnpm notes:check` reads every stored note of the people asked for again with the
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

On the whole firm, the spot check read a fixed random 500 notes and flagged 62. An LLM reviewer, not the author, read
those 62: none contradicts a hidden fact, and 2 (0.4% of the 500) hint at something the plan did not give. The 500 were
drawn before two rules were added and 111 people's notes were written again.
