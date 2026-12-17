import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { cache, Suspense, type ReactNode } from "react";
import { modelName, resultSections, ScrollBox } from "@/components/method-results";
import { PipelineDiagram } from "@/components/pipeline-diagram";
import { WorkedExampleView } from "@/components/worked-example-view";
import { DEPTH } from "@/lib/bench";
import { BRIEFS } from "@/lib/briefs";
import { CHECK_SETTINGS } from "@/lib/criteria-check";
import { siteDatabase } from "@/lib/db";
import { FIRM_YEAR } from "@/lib/facts";
import { COMPANY_COUNT, FULL_SIZE, PLANT_MATCH_RATE, PLANT_RATE, SEARCH_COUNT } from "@/lib/firm";
import {
  MISSING_OWNERSHIP_RATE,
  MISSING_REVENUE_RATE,
  MISSING_STAGE_RATE,
  STALE_OLDER_RATE,
  STALE_RECENT_FROM,
  STALE_RECENT_RATE,
  TITLE_VARIANT_RATE,
} from "@/lib/firm-visible";
import { formatDate } from "@/lib/format";
import { CHECK_DEPTH } from "@/lib/full-funnel";
import { FUNNEL_SETTINGS } from "@/lib/funnel";
import { PARSE_EFFORT, PARSE_MODEL } from "@/lib/funnel-criteria";
import { MATCH_SIMILARITY } from "@/lib/hybrid";
import { JUDGE_HIVE_THINKING } from "@/lib/judge-hive";
import { loadMethodData } from "@/lib/method";
import { NOTES_MODEL } from "@/lib/notes-hive";
import { SPOT_CHECK_MODEL } from "@/lib/notes-spot-check";
import { HYBRID_LANE_DEPTH, PIPELINE_NAMES, pipelineLabel, RERANK_DEPTH } from "@/lib/pipelines";
import { FAMILIES, formatPercent } from "@/lib/results";
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, RERANK_MODEL } from "@/lib/voyage";
import storedExample from "@/lib/worked-example.json";
import { WorkedExample } from "@/lib/worked-example";

export const metadata: Metadata = {
  title: "Method · Shortlist Bench",
  description: "How the fictional firm, its answer keys, the search pipelines and the scores of Shortlist Bench are made.",
};

const example = WorkedExample.parse(storedExample);
const devBriefs = BRIEFS.filter((brief) => brief.set === "dev");
const testBriefs = BRIEFS.filter((brief) => brief.set === "test");

// Read once per request, for the table of contents and the sections that show stored results.
const methodData = cache(async () => {
  await connection();
  return loadMethodData(siteDatabase);
});

// Sections before and after the stored results, which appear between them once they exist.
const BEFORE = [
  { id: "data", title: "Two layers of data" },
  { id: "notes", title: "Notes and the leak check" },
  { id: "answer-keys", title: "Briefs and answer keys" },
  { id: "example", title: "A worked example" },
  { id: "pipelines", title: "The pipelines, stage by stage" },
  { id: "filters", title: "Hard filters and soft boosts" },
  { id: "chunks", title: "Chunks, and scoring people from them" },
  { id: "metrics", title: "Metrics" },
];
const AFTER = [
  { id: "tuning", title: "Dev and test split" },
  { id: "models", title: "Which model did what" },
  { id: "repeat-runs", title: "Batch jobs and repeat runs" },
  { id: "logging", title: "Live searches are logged" },
  { id: "limits", title: "Known limits" },
];
type Entry = { id: string; title: string };

export default function MethodPage() {
  const section = (id: string) => {
    const entry = [...BEFORE, ...AFTER].find((known) => known.id === id);
    if (!entry) throw new Error(`The Method page has no section ${id}`);
    return entry;
  };
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-5 pb-24 sm:px-8">
      <header className="pt-16 sm:pt-24">
        <p className="text-sm font-medium tracking-wide text-primary">Method</p>
        <h1 className="mt-4 max-w-3xl text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          How the firm, the answer keys and the scores are made.
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-8 text-muted-foreground">
          Every person is invented, so the truth about each one is known. Code decides who matches a brief from that
          truth; the search pipelines only ever see the messy record a real CRM would hold.
        </p>
      </header>

      <Suspense fallback={<Contents entries={[...BEFORE, ...AFTER]} />}>
        <FullContents />
      </Suspense>

      <Section entry={section("data")}>
        <Lead>
          The generator makes the truth first, in code, with no model, then writes the messy visible record from it.
        </Lead>
        <div className="mt-8 grid gap-3 text-sm leading-6 sm:grid-cols-[1fr_auto_1fr] sm:items-stretch">
          <Box title="Hidden facts" note="Never read by a pipeline">
            Every seat each person has held (function, level, company, years), where they live and would move, how open
            they are to a move, their expected pay, the seat they want next, and each candidacy in the firm&apos;s past
            searches. For each company: industry, funding stage, ownership, revenue, head count, headquarters.
          </Box>
          <span aria-hidden="true" className="self-center text-center text-muted-foreground">
            <span className="sm:hidden">↓</span>
            <span className="hidden sm:inline">→</span>
          </span>
          <Box title="Visible record" note="All a pipeline can read">
            Profiles (name, headline, location), work-history rows, the CRM&apos;s company records, one line per past-search
            candidacy, and 2 to 4 recruiter notes or call summaries per person.
          </Box>
        </div>
        <p className="mt-6 max-w-2xl leading-7 text-muted-foreground">
          The firm holds {FULL_SIZE.toLocaleString("en-US")} people, {COMPANY_COUNT.toLocaleString("en-US")} companies and {SEARCH_COUNT} past
          searches, all from one seed: person N is the same at every firm size. The visible record is messy on purpose:
        </p>
        <ul className="mt-4 max-w-2xl list-disc space-y-1 pl-5 leading-7 text-muted-foreground">
          <li>About {formatPercent(TITLE_VARIANT_RATE)} of titles are written another way (&ldquo;Head of Engineering&rdquo;, &ldquo;VP, Eng&rdquo;).</li>
          <li>
            A profile is stale, its newest job missing and told only in a note, for {formatPercent(STALE_RECENT_RATE)} of
            people whose newest job began in {STALE_RECENT_FROM} or later and {formatPercent(STALE_OLDER_RATE)} of others
            with more than one job.
          </li>
          <li>
            Company records lack the funding stage for about {formatPercent(MISSING_STAGE_RATE)} of companies that have one, the
            ownership for {formatPercent(MISSING_OWNERSHIP_RATE)} and the revenue for {formatPercent(MISSING_REVENUE_RATE)}.
          </li>
        </ul>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          The database enforces the split: hidden facts sit in their own schema, and the login every pipeline uses gets a
          permission error if it tries to read them. This site&apos;s login reads only stored runs.
        </p>
      </Section>

      <Section entry={section("notes")}>
        <Lead>
          Notes are written by a model, but only from a plan made in code, and every note is checked against that plan
          before it is kept.
        </Lead>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          The plan says which hidden facts each note carries and when it was written. {modelName(NOTES_MODEL)} then wrote{" "}
          all 60,555 notes for the {FULL_SIZE.toLocaleString("en-US")} people, for $11.52, told to add no fact of a kind a brief can test.
          Every note passed a word scan and a blind reading: the same model read the finished note without the plan, and
          code compared what it found with the plan. A person whose notes failed was written again, up to ten times a
          round.
        </p>
        <dl className="mt-6 grid max-w-3xl gap-4 border-y py-6 sm:grid-cols-3">
          <Figure value="126 of 130" label="errors the checks caught, 96 the writer made and 34 planted, on 174 notes labelled during the build" />
          <Figure value="1 of 44" label="good notes the checks rejected, on the same set" />
          <Figure value="0 of 62" label="notes Claude Haiku flagged, of a random 500, that contradict a hidden fact" />
        </dl>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          That last figure is the leak check, by a different model family from the writer. An LLM reviewer read the 62
          flagged notes during the build, not the author: none contradicts a fact, and 2 (0.4% of the 500) hint at
          something the plan did not give. The 500 were drawn before two rules were added and 111 people&apos;s notes were
          written again.
        </p>
      </Section>

      <Section entry={section("answer-keys")}>
        <Lead>
          A brief is a recruiter&apos;s sentence plus a rule over hidden facts. Its answer key is exactly the people the
          rule selects, so it is code, not anyone&apos;s judgement.
        </Lead>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          The {BRIEFS.length} briefs were drafted with an LLM and reviewed by the author. A second matcher, written only from the approved wording of each brief, matched all{" "}
          {BRIEFS.length} answer keys person by person. Each family is built to break a different way of searching:
        </p>
        <ScrollBox label="Briefs by family">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">Briefs by family, in the dev and test sets</caption>
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="py-3 pr-4 font-medium">Family</th>
                <th scope="col" className="py-3 pr-4 font-medium">Why it is hard</th>
                <th scope="col" className="py-3 pr-4 text-right font-medium">Dev</th>
                <th scope="col" className="py-3 text-right font-medium">Test</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {[...FAMILIES].map(([family, { name, hard }]) => (
                <tr key={family} className="border-b">
                  <th scope="row" className="py-3 pr-4 font-medium">{name}</th>
                  <td className="py-3 pr-4 text-muted-foreground">{hard}</td>
                  <td className="py-3 pr-4 text-right">{devBriefs.filter((brief) => brief.family === family).length}</td>
                  <td className="py-3 text-right">{testBriefs.filter((brief) => brief.family === family).length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollBox>
        <p className="mt-6 max-w-2xl leading-7 text-muted-foreground">
          Matches are planted. {formatPercent(PLANT_RATE)} of people, never one a past search placed, are drawn again and
          again until they fit one brief: {formatPercent(PLANT_MATCH_RATE)} as a match, the rest as a near-miss that
          breaks exactly one of its conditions. The rule still decides the answer key, which holds 12 to 78 people per
          brief.
        </p>
        <h3 className="mt-8 font-semibold">Readings stated openly</h3>
        <ul className="mt-2 max-w-2xl list-disc space-y-1 pl-5 leading-7 text-muted-foreground">
          <li>
            A time window means overlap: a seat from 2021 to 2024 matches &ldquo;between 2019 and 2022&rdquo;, as does one
            ending in 2019. A current seat runs to {FIRM_YEAR}.
          </li>
          <li>A past-seat brief also counts someone who still holds that seat.</li>
          <li>
            &ldquo;VP&rdquo; means VP exactly, not SVP. &ldquo;Leader&rdquo; means VP, SVP or C-level, and &ldquo;head
            of&rdquo; VP or SVP.
          </li>
          <li>People &ldquo;from&rdquo; a kind of company are those whose current employer is that kind.</li>
          <li>
            Reaching a past-search stage counts any later stage too, and &ldquo;not placed&rdquo; means not placed in that
            same search.
          </li>
          <li>
            Each company has one funding stage and one owner for all time, so &ldquo;a Series B fintech in 2019&rdquo; means
            a fintech that is Series B in the data.
          </li>
          <li>Company conditions use the company&apos;s true details, even where the visible record lacks them.</li>
        </ul>
      </Section>

      <Section entry={section("example")}>
        <Lead>
          {example.person.name}, fictional like everyone here, is in the answer key because of a hidden fact. The profile
          does not show it; one note does.
        </Lead>
        <WorkedExampleView example={example} />
        <p className="mt-4 max-w-2xl text-sm leading-6 text-muted-foreground">
          A snapshot of the database on {formatDate(example.madeAt)}, from dev brief {example.brief.id}. This person&apos;s
          case is one of those that led the funnel to read jobs from notes, so the funnel finding them is no surprise.
        </p>
      </Section>

      <Section entry={section("pipelines")}>
        <Lead>
          Each pipeline takes the recruiter&apos;s sentence and returns up to {DEPTH} ranked people. Hybrid + rerank builds
          on Hybrid, which builds on Keyword and Vector. The funnel is a separate design, so its gain over them comes from
          several steps at once.
        </Lead>
        <div className="mt-8">
          <PipelineDiagram pipelines={PIPELINE_NAMES.map((pipeline) => ({ pipeline, label: pipelineLabel(pipeline) }))} />
        </div>
        <dl className="mt-8 max-w-3xl space-y-4 leading-7 text-muted-foreground">
          <Term term="Keyword">
            Postgres full-text search over every chunk. The sentence becomes its stemmed words joined with OR, since
            requiring every word would match almost nobody.
          </Term>
          <Term term="Vector">
            Cosine similarity between the sentence and every chunk, embedded with {EMBEDDING_MODEL}.
          </Term>
          <Term term="Hybrid">
            Keyword&apos;s and Vector&apos;s rankings fused by reciprocal rank fusion: a person scores 1 / (60 + rank) in each
            ranking, over each one&apos;s top {HYBRID_LANE_DEPTH}.
          </Term>
          <Term term="Hybrid + rerank">
            Hybrid&apos;s top {RERANK_DEPTH}, reordered by {RERANK_MODEL} reading each person&apos;s whole visible record.
            Reordering inside the top {RERANK_DEPTH} cannot change recall there; it can only change who is in the top
            10 and 30.
          </Term>
          <Term term="Funnel retrieval">
            {modelName(PARSE_MODEL)} reads the sentence into criteria. Two lanes then run side by side: a structured lane
            over work-history rows and company records (next section), keeping its top{" "}
            {FUNNEL_SETTINGS.structuredDepth}, and a notes lane, Vector over every chunk with no filter, keeping its
            top {FUNNEL_SETTINGS.notesDepth}. The notes lane finds people whose facts are only in notes or whose
            profile is stale. The lanes merge by reciprocal rank fusion (constant {FUNNEL_SETTINGS.mergeK}), the structured
            lane counting for more, into a pool of {FUNNEL_SETTINGS.poolSize}. When a past search is a must-have,
            only people with a past-search line stay in the pool. There is no reranker: on the dev briefs it did not
            beat the merged order.
          </Term>
          <Term term="Full funnel (Haiku and Sonnet)">
            Funnel retrieval, then a criteria check: the model reads one person&apos;s whole visible record per call and
            gives, for every criterion, pass or fail with a quote. Code looks for each quote in the record. A pass whose
            quote is not there becomes a fail. People who pass every must-have come first, then the rest in the
            funnel&apos;s order. Fixed review, the default, checks the top {CHECK_DEPTH}. Adaptive review reads pages of
            people until several pages in a row have nobody passing. The two pipelines differ in the checking model,{" "}
            {modelName(CHECK_SETTINGS.haiku.model)} or {modelName(CHECK_SETTINGS.sonnet.model)}, and its output limit,{" "}
            {CHECK_SETTINGS.haiku.maxTokens.toLocaleString("en-US")} or {CHECK_SETTINGS.sonnet.maxTokens.toLocaleString("en-US")}{" "}
            tokens.
          </Term>
        </dl>
      </Section>

      <Section entry={section("filters")}>
        <Lead>
          The structured lane filters only on fields that are reliable in the record. Everything else can raise a
          person&apos;s score but never exclude them.
        </Lead>
        <ScrollBox label="Hard filters and soft boosts">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">Which criteria filter and which boost, and why</caption>
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="py-3 pr-4 font-medium">Criterion</th>
                <th scope="col" className="py-3 pr-4 font-medium">Used as</th>
                <th scope="col" className="py-3 font-medium">Why</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b align-top">
                <th scope="row" className="py-3 pr-4 font-medium">Years (as overlap), industry</th>
                <td className="py-3 pr-4">Hard filter, when a must-have</td>
                <td className="py-3 text-muted-foreground">Every row has its years and every company its industry.</td>
              </tr>
              <tr className="border-b align-top">
                <th scope="row" className="py-3 pr-4 font-medium">Function and level</th>
                <td className="py-3 pr-4">Soft boost</td>
                <td className="py-3 text-muted-foreground">
                  Read from the title by patterns a recruiter would use. A strict title filter would drop the Head of
                  Engineering who is a real VP.
                </td>
              </tr>
              <tr className="border-b align-top">
                <th scope="row" className="py-3 pr-4 font-medium">Funding stage, ownership, revenue, head count, headquarters</th>
                <td className="py-3 pr-4">Soft boost</td>
                <td className="py-3 text-muted-foreground">Company records lack some of these.</td>
              </tr>
            </tbody>
          </table>
        </ScrollBox>
        <p className="mt-6 max-w-2xl leading-7 text-muted-foreground">
          A matching must-have adds {FUNNEL_SETTINGS.boost.mustHave} to a row&apos;s score and a matching preference{" "}
          {FUNNEL_SETTINGS.boost.niceToHave}. A company detail the record lacks adds {formatPercent(FUNNEL_SETTINGS.boost.unknownShare)}{" "}
          of that, since it may match. A person scores their best row. A job named only in a note counts as a current row
          when a must-have company detail could match it.
        </p>
      </Section>

      <Section entry={section("chunks")}>
        <Lead>One chunk per profile, per note and per past-search line, each opening with a line that says whose it is.</Lead>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          A profile chunk holds the headline, location and whole work history, with what the CRM records about each
          company. The context line (name, current title, kind and date) is what lets a note that only says &ldquo;she&rdquo; match.
          Each job is stored twice on purpose: as a row for the structured lane, and in the profile text for Keyword and
          Vector. Chunks are embedded with {EMBEDDING_MODEL} at {EMBEDDING_DIMENSIONS} dimensions, stored as half-precision
          vectors. Keyword and Vector score a person by their best chunk plus 10% for each other chunk that matches: in
          Vector, a chunk matches at a cosine similarity of {MATCH_SIMILARITY} or more.
        </p>
      </Section>

      <Section entry={section("metrics")}>
        <Lead>Recall shows who a pipeline found; precision shows how much of the top of its list is right.</Lead>
        <dl className="mt-4 max-w-3xl space-y-3 leading-7 text-muted-foreground">
          <Term term={`Recall in top ${DEPTH}`}>the share of the answer key in the pipeline&apos;s first {DEPTH} results.</Term>
          <Term term="Precision in top 10 and top 30">
            the share of the first 10 or 30 places held by answer-key people. A shorter list counts its empty places as
            misses. Answer keys hold 12 to 78 people, so on a small one precision in the top 30 cannot reach 100%.
          </Term>
          <Term term="Latency">
            median and 95th percentile, end to end per search, on the machine that ran the benchmark, leaving out waits
            for providers&apos; rate limits and the spend ledger&apos;s bookkeeping.
          </Term>
          <Term term="Cost per search">
            what the search&apos;s paid calls cost, from the tokens each call reported: live calls at list prices, calls
            through Anthropic&apos;s batch API at its half price.
          </Term>
          <Term term="Agreement with the hidden facts">
            for the full funnels, how often the check&apos;s pass or fail on one criterion for one person matches the
            hidden facts, over the people checked. Checks that were refused or cut off are left out.
          </Term>
        </dl>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          A quote shown as evidence is always in the record, but it can still mislead: it may leave out a &ldquo;not&rdquo;
          just before it, or come from an older note.
        </p>
      </Section>

      <Suspense fallback={null}>
        <StoredResults />
      </Suspense>

      <Section entry={section("tuning")}>
        <Lead>
          Everything was tuned on the {devBriefs.length} dev briefs. The {testBriefs.length} test briefs are run only for
          the reported numbers.
        </Lead>
        <ul className="mt-4 max-w-2xl list-disc space-y-2 pl-5 leading-7 text-muted-foreground">
          <li>
            The parser&apos;s prompt was tuned on the dev briefs only. Its first version was written by someone who had
            also read the test briefs; the three clauses that could not be traced to a dev brief were removed before any
            test run.
          </li>
          <li>
            The criteria check&apos;s rules were written from its mistakes on the dev briefs. One example used the same
            years as a test brief; it was found in review and changed before any test score was seen.
          </li>
        </ul>
      </Section>

      <Section entry={section("models")}>
        <Lead>
          The notes were written by {modelName(NOTES_MODEL)}. The criteria check in every search, and the spot check of
          the notes, are Claude, a different family.
        </Lead>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          The writer&apos;s own model reads each note back blind before it is kept, and is one of the three judges in the
          judge check, where it reads notes it wrote.
        </p>
        <ScrollBox label="Which model did what">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">The model behind each job</caption>
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="py-3 pr-4 font-medium">Job</th>
                <th scope="col" className="py-3 font-medium">Model</th>
              </tr>
            </thead>
            <tbody>
              <ModelRow job="Write the notes, and read each one back blind" model={modelName(NOTES_MODEL)} detail="on Hive; the blind reading at temperature 0" />
              <ModelRow job="Spot-check 500 notes for leaks" model={modelName(SPOT_CHECK_MODEL)} />
              <ModelRow job="Read a search into criteria" model={modelName(PARSE_MODEL)} detail={`effort ${PARSE_EFFORT}`} />
              <ModelRow job="Criteria check, Full funnel (Haiku) and live search" model={modelName(CHECK_SETTINGS.haiku.model)} detail={`effort ${CHECK_SETTINGS.haiku.effort}, ${CHECK_SETTINGS.haiku.thinking} thinking`} />
              <ModelRow job="Criteria check, Full funnel (Sonnet)" model={modelName(CHECK_SETTINGS.sonnet.model)} detail={`effort ${CHECK_SETTINGS.sonnet.effort}, ${CHECK_SETTINGS.sonnet.thinking} thinking`} />
              <ModelRow
                job="Judge check"
                model={[CHECK_SETTINGS.haiku.model, CHECK_SETTINGS.sonnet.model, NOTES_MODEL].map(modelName).join(", ")}
                detail={`Claude by batch, with the pipelines' settings; DeepSeek live, thinking at ${JUDGE_HIVE_THINKING.effort} effort`}
              />
              <ModelRow job="Embed chunks and searches" model={EMBEDDING_MODEL} detail={`Voyage AI, ${EMBEDDING_DIMENSIONS} dimensions`} />
              <ModelRow job="Rerank, in Hybrid + rerank" model={RERANK_MODEL} detail="Voyage AI" />
              <ModelRow job="Draft the briefs" model="A Claude model" detail="each reviewed by the author" />
            </tbody>
          </table>
        </ScrollBox>
      </Section>

      <Section entry={section("repeat-runs")}>
        <Lead>A repeat run can differ slightly, because the Claude calls cannot be given a fixed temperature.</Lead>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          The version of Claude&apos;s API this project uses no longer accepts a temperature, so parsing and the criteria
          check run at the model&apos;s default. Latency comes only from live calls: a pipeline whose model calls went
          through Anthropic&apos;s batch API shows its latency as not measured.
        </p>
        <Suspense fallback={null}>
          <BatchPipelines />
        </Suspense>
      </Section>

      <Section entry={section("logging")}>
        <Lead>Every live search is logged, with its query.</Lead>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          A search on the <Link href="/search" className="text-primary underline-offset-4 hover:underline">Search page</Link>{" "}
          records the access link&apos;s label, the query, the time, how it ended, its latency and its cost. A search
          refused for a limit only raises that link&apos;s count of refusals for the day. Each link also records when it
          was first and last opened. Nothing else about the visitor, such as an IP address, is stored.
        </p>
      </Section>

      <Section entry={section("limits")}>
        <Lead>The data is synthetic, and that shapes what the numbers can say.</Lead>
        <ul className="mt-4 max-w-2xl list-disc space-y-2 pl-5 leading-7 text-muted-foreground">
          <li>
            Every person, company and note is invented. The notes come from one model writing from a plan, so they are
            more regular than a real firm&apos;s.
          </li>
          <li>Many matches are planted, so how common they are in this firm says nothing about a real one.</li>
          <li>
            Code makes sure every tested fact is somewhere in the visible record, in a field or a note. A real CRM often
            lacks the fact altogether.
          </li>
          <li>
            The parser reads a search into the same fields the briefs&apos; rules are built from, a closer fit than real
            searches would give.
          </li>
          <li>
            The structured lane&apos;s title patterns cover every title form in the firm&apos;s visible records, so it reads
            titles better than it would in a real, messier CRM.
          </li>
          <li>No brief asks for a soft quality such as &ldquo;a strong leader&rdquo;: only hidden facts are tested.</li>
          <li>
            The briefs were drafted with a Claude model, the family that also checks people, so their wording may suit
            it.
          </li>
          <li>
            The baselines had one constant tuned on the dev briefs, Vector&apos;s match threshold; the funnel had a full
            tuning pass on them.
          </li>
          <li>
            Pipeline scores carry no intervals. With {testBriefs.length} test briefs in {FAMILIES.size} families, a gap
            of a few points, or a family&apos;s score, may be chance.
          </li>
          <li>Latency was measured on one machine against one database, and moves with their load.</li>
        </ul>
      </Section>
    </main>
  );
}

async function FullContents() {
  const data = await methodData();
  const stored = resultSections(data).map(({ id, title }) => ({ id, title }));
  return <Contents entries={[...BEFORE, ...stored, ...AFTER]} />;
}

function Contents({ entries }: { entries: Entry[] }) {
  return (
    <nav aria-labelledby="contents-heading" className="mt-10 border-y py-6">
      <h2 id="contents-heading" className="text-sm font-medium">
        On this page
      </h2>
      <ol className="mt-3 gap-x-8 text-sm sm:columns-2 lg:columns-3">
        {entries.map((entry) => (
          <li key={entry.id} className="py-0.5 break-inside-avoid">
            <a href={`#${entry.id}`} className="text-muted-foreground hover:text-primary">
              {entry.title}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

async function StoredResults() {
  const data = await methodData();
  if (data.failed) {
    return (
      <p role="status" className="mt-20 max-w-2xl rounded-lg border p-4 leading-7 sm:mt-24">
        The stored results could not be loaded, so this page leaves them out for now. Everything else on it is fixed text.
      </p>
    );
  }
  return resultSections(data).map(({ id, title, body }) => (
    <Section key={id} entry={{ id, title }}>
      {body}
    </Section>
  ));
}

async function BatchPipelines() {
  const { run } = await methodData();
  if (!run || run.batchPipelines.length === 0) return null;
  return (
    <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
      In run {run.runId}, the published run, these pipelines went through the batch API: {run.batchPipelines.join(", ")}.
    </p>
  );
}

function Section({ entry, children }: { entry: Entry; children: ReactNode }) {
  return (
    <section id={entry.id} aria-labelledby={`${entry.id}-heading`} className="mt-20 scroll-mt-8 sm:mt-24">
      <h2 id={`${entry.id}-heading`} className="mb-4 text-2xl font-semibold tracking-tight">
        {entry.title}
      </h2>
      {children}
    </section>
  );
}

function Lead({ children }: { children: ReactNode }) {
  return <p className="max-w-2xl text-lg leading-8">{children}</p>;
}

function Box({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border p-4">
      <p className="font-semibold">{title}</p>
      <p className="text-xs text-muted-foreground">{note}</p>
      <p className="mt-2 text-muted-foreground">{children}</p>
    </div>
  );
}

function Figure({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col-reverse justify-end gap-1">
      <dt className="text-sm leading-5 text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">{value}</dd>
    </div>
  );
}

function Term({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="inline font-medium text-foreground">{term}: </dt>
      <dd className="inline">{children}</dd>
    </div>
  );
}

function ModelRow({ job, model, detail }: { job: string; model: string; detail?: string }) {
  return (
    <tr className="border-b align-top">
      <th scope="row" className="py-3 pr-4 font-medium">{job}</th>
      <td className="py-3">
        {model}
        {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
      </td>
    </tr>
  );
}
