import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { cache, Suspense, type ReactNode } from "react";
import { modelName, resultSections, ScrollBox } from "@/components/method-results";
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
import { REVIEWS } from "@/lib/full-funnel";
import { FUNNEL_SETTINGS } from "@/lib/funnel";
import { PARSE_EFFORT, PARSE_MODEL } from "@/lib/funnel-criteria";
import { JUDGE_HIVE_THINKING } from "@/lib/judge-hive";
import { SEARCH_TIME_LIMIT_MS } from "@/lib/live-search";
import { loadMethodData } from "@/lib/method";
import { NOTES_MODEL } from "@/lib/notes-hive";
import { SPOT_CHECK_MODEL } from "@/lib/notes-spot-check";
import { HYBRID_LANE_DEPTH, RERANK_DEPTH } from "@/lib/pipelines";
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
  { id: "pipelines", title: "The pipelines" },
  { id: "filters", title: "Hard filters and soft boosts" },
  { id: "metrics", title: "Metrics" },
];
const AFTER = [
  { id: "tuning", title: "Dev and test split" },
  { id: "models", title: "Which model did what" },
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
          Every person is invented, so the truth about each is known. Code decides who matches a brief from that truth;
          the pipelines see only the messy record a real CRM would hold.
        </p>
      </header>

      <Suspense fallback={<Contents entries={[...BEFORE, ...AFTER]} />}>
        <FullContents />
      </Suspense>

      <Section entry={section("data")}>
        <Lead>
          Code makes the truth first, with no model, then writes a messy visible record from it.
        </Lead>
        <div className="mt-8 grid gap-3 text-sm leading-6 sm:grid-cols-[1fr_auto_1fr] sm:items-stretch">
          <Box title="Hidden facts" note="Never read by a pipeline">
            Every seat held (function, level, company, years), location, where and how readily they would move, pay, the
            seat wanted next, and each past-search candidacy. Each company&apos;s industry, funding stage,
            ownership, revenue, head count and headquarters.
          </Box>
          <span aria-hidden="true" className="self-center text-center text-muted-foreground">
            <span className="sm:hidden">↓</span>
            <span className="hidden sm:inline">→</span>
          </span>
          <Box title="Visible record" note="All a pipeline can read">
            Profiles (name, headline, location), work-history rows, the CRM&apos;s company records, a line per past-search
            candidacy, and 2 to 4 recruiter notes or call summaries per person.
          </Box>
        </div>
        <p className="mt-6 max-w-2xl leading-7 text-muted-foreground">
          The firm holds {FULL_SIZE.toLocaleString("en-US")} people, {COMPANY_COUNT.toLocaleString("en-US")} companies and{" "}
          {SEARCH_COUNT} past searches. The visible record is messy on purpose:
        </p>
        <ul className="mt-4 max-w-2xl list-disc space-y-1 pl-5 leading-7 text-muted-foreground">
          <li>About {formatPercent(TITLE_VARIANT_RATE)} of titles are written another way (&ldquo;Head of Engineering&rdquo;, &ldquo;VP, Eng&rdquo;).</li>
          <li>
            A profile is stale, its newest job told only in a note, for {formatPercent(STALE_RECENT_RATE)} of people whose
            newest job began in {STALE_RECENT_FROM} or later and {formatPercent(STALE_OLDER_RATE)} of others with more than
            one job.
          </li>
          <li>
            Company records lack the funding stage for about {formatPercent(MISSING_STAGE_RATE)} of companies that have one,
            the ownership for {formatPercent(MISSING_OWNERSHIP_RATE)} and the revenue for {formatPercent(MISSING_REVENUE_RATE)}.
          </li>
        </ul>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          Hidden facts sit in a schema the pipelines&apos; login cannot read; this site&apos;s login reads only stored
          runs.
        </p>
      </Section>

      <Section entry={section("notes")}>
        <Lead>
          Code plans each note&apos;s date and hidden facts. {modelName(NOTES_MODEL)} wrote all 60,555 notes from those
          plans for $11.52, told to add no fact of a kind a brief can test.
        </Lead>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          Each passed a word scan and a blind reading: the same model read it without the plan, and code compared what
          it found with the plan. Failed people were rewritten, up to ten times a round.
        </p>
        <dl className="mt-6 grid max-w-3xl gap-4 border-y py-6 sm:grid-cols-3">
          <Figure value="126 of 130" label="errors the checks caught, 96 the writer made and 34 planted, on 174 notes labelled during the build" />
          <Figure value="1 of 44" label="good notes the checks rejected, on the same set" />
          <Figure value="0 of 62" label="notes Claude Haiku flagged, of a random 500, that contradict a hidden fact" />
        </dl>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          In that leak check, by a different model family, an LLM reviewer, not the author, read the 62 flagged notes:
          none contradicts a fact; 2 (0.4% of the 500) hint at something the plan did not give. The 500 were drawn before
          two rules were added and 111 people&apos;s notes rewritten.
        </p>
      </Section>

      <Section entry={section("answer-keys")}>
        <Lead>
          A brief is a recruiter&apos;s sentence plus a rule over hidden facts. Its answer key is exactly the people the
          rule selects, so it is code, not anyone&apos;s judgement.
        </Lead>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          The author reviewed all {BRIEFS.length} briefs. A second matcher, written only from each brief&apos;s approved
          wording, matched all {BRIEFS.length} answer keys person by person.
        </p>
        <ScrollBox label="Briefs by family">
          <table className="w-full text-left text-sm">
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
          Matches are planted: {formatPercent(PLANT_RATE)} of people, never one a past search placed, are drawn again until
          they fit one brief, {formatPercent(PLANT_MATCH_RATE)} as a match and the rest as a near-miss that breaks exactly
          one condition. The rule still decides the answer key, which holds 12 to 78 people per brief.
        </p>
        <details className="mt-6 max-w-2xl">
          <summary className="cursor-pointer font-semibold">How the briefs&apos; words are read</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 leading-7 text-muted-foreground">
            <li>
              A time window means overlap: a seat from 2021 to 2024 matches &ldquo;between 2019 and 2022&rdquo;, as does
              one ending in 2019. A current seat runs to {FIRM_YEAR}.
            </li>
            <li>A past-seat brief also counts someone who still holds that seat.</li>
            <li>
              &ldquo;VP&rdquo; means VP exactly, not SVP. &ldquo;Leader&rdquo; means VP, SVP or C-level, and &ldquo;head
              of&rdquo; VP or SVP.
            </li>
            <li>People &ldquo;from&rdquo; a kind of company are those whose current employer is that kind.</li>
            <li>
              Reaching a past-search stage counts any later stage too; &ldquo;not placed&rdquo; means not placed in that
              same search.
            </li>
            <li>
              A company has one funding stage and one owner for all time, so &ldquo;a Series B fintech in 2019&rdquo; is a
              fintech that is Series B in the data.
            </li>
            <li>Company conditions use the company&apos;s true details, even where the visible record lacks them.</li>
          </ul>
        </details>
      </Section>

      <Section entry={section("example")}>
        <Lead>
          {example.person.name}, fictional like everyone here, is in the answer key because of a hidden fact. The profile
          does not show it; one note does.
        </Lead>
        <WorkedExampleView example={example} />
        <p className="mt-4 max-w-2xl text-sm leading-6 text-muted-foreground">
          A snapshot of {formatDate(example.madeAt)}. Cases like this led the funnel to read jobs from notes, so its
          finding this person is no surprise.
        </p>
      </Section>

      <Section entry={section("pipelines")}>
        <Lead>
          Each pipeline turns the sentence into up to {DEPTH} ranked people. Hybrid + rerank builds on Hybrid, which
          builds on Keyword and Vector; the funnel is a separate design, so its gain mixes several steps.
        </Lead>
        <dl className="mt-8 max-w-3xl space-y-4 leading-7 text-muted-foreground">
          <Term term="Chunks">
            one per profile, note and past-search line, each opening with name, current title, kind and date, so a note
            that only says &ldquo;she&rdquo; can match. A profile chunk holds the headline, location and work history, with
            the CRM&apos;s record of each company.
          </Term>
          <Term term="Keyword">
            Postgres full-text search over every chunk, stemmed words joined with OR: requiring all matches almost nobody.
            A person scores their best chunk plus 10% for each other chunk that shares a word.
          </Term>
          <Term term="Vector">
            Cosine similarity between the sentence and each person&apos;s best chunk, after a first pass over every
            embedding&apos;s signs keeps the 6,000 nearest chunks.
          </Term>
          <Term term="Hybrid">
            Keyword&apos;s and Vector&apos;s top {HYBRID_LANE_DEPTH} fused by reciprocal rank fusion: a person scores 1 /
            (60 + rank) in each.
          </Term>
          <Term term="Hybrid + rerank">
            Hybrid&apos;s top {RERANK_DEPTH}, reordered by {RERANK_MODEL} reading each whole record, which changes only
            who is in the top 10 and 30.
          </Term>
          <Term term="Funnel retrieval">
            {modelName(PARSE_MODEL)} reads the sentence into criteria. A structured lane over work-history rows and company
            records keeps its top {FUNNEL_SETTINGS.structuredDepth.toLocaleString("en-US")}; a notes lane, Vector with no filter,
            keeps its top {FUNNEL_SETTINGS.notesDepth.toLocaleString("en-US")}, finding facts told only in notes. Reciprocal rank fusion (constant{" "}
            {FUNNEL_SETTINGS.mergeK}), the structured lane weighing {FUNNEL_SETTINGS.structuredWeight} to the notes
            lane&apos;s 1, merges them into a pool of {FUNNEL_SETTINGS.poolSize.toLocaleString("en-US")}. A must-have past search keeps only people with a past-search line. No reranker: on
            the dev briefs it did not beat the merged order.
          </Term>
          <Term term="Full funnel (Haiku and Sonnet)">
            Funnel retrieval, then a criteria check: per call the model reads one person&apos;s whole record and gives each
            criterion pass or fail with a quote; a pass whose quote is not in the record becomes a fail. People who pass
            every must-have come first, then the rest in the funnel&apos;s order. The two differ in model,{" "}
            {modelName(CHECK_SETTINGS.haiku.model)} or {modelName(CHECK_SETTINGS.sonnet.model)}, and output limit,{" "}
            {CHECK_SETTINGS.haiku.maxTokens.toLocaleString("en-US")} or {CHECK_SETTINGS.sonnet.maxTokens.toLocaleString("en-US")}{" "}
            tokens.
          </Term>
          <Term term="Adaptive and fixed review">
            The benchmark&apos;s Full funnel (Haiku) checks pages of {REVIEWS.adaptive.pageSize} until{" "}
            {REVIEWS.adaptive.pageSize * REVIEWS.adaptive.emptyPages} people judged in a row fail, or{" "}
            {REVIEWS.adaptive.depth.toLocaleString("en-US")} people. Reviewing until matches run out was the author&apos;s design going in; tuning
            cut the stop from 5 empty pages to {REVIEWS.adaptive.emptyPages}, as the fifth found one more right person
            across the dev briefs for 24 more checks a brief. One similarity or rerank-score cut for every search was
            tested and dropped: scores sit on a different scale for each brief. Full funnel (Sonnet) and live search check
            the top {REVIEWS.fixed.depth} at once: on Sonnet, one adaptive search could cost more than the spending cap; live, its
            check would take about 2 minutes against 13 seconds, past the {SEARCH_TIME_LIMIT_MS / 1000}-second limit.
          </Term>
        </dl>
      </Section>

      <Section entry={section("filters")}>
        <ScrollBox label="Hard filters and soft boosts">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Criteria used as filters or boosts</caption>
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
                  Read from titles by recruiter patterns; a strict filter would drop the Head of Engineering who is a
                  real VP.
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
          A matching must-have adds {FUNNEL_SETTINGS.boost.mustHave} to a row&apos;s score, a preference{" "}
          {FUNNEL_SETTINGS.boost.niceToHave}, and a company detail the record lacks {formatPercent(FUNNEL_SETTINGS.boost.unknownShare)}{" "}
          of that. A person scores their best row. A job named only in a note counts as a current row when a must-have
          company detail could match it, unless it is the client of a past search that did not place them.
        </p>
      </Section>

      <Section entry={section("metrics")}>
        <dl className="max-w-3xl space-y-3 leading-7 text-muted-foreground">
          <Term term={`Recall in top ${DEPTH}`}>the share of the answer key in the pipeline&apos;s first {DEPTH} results.</Term>
          <Term term="Precision in top 10 and top 30">
            the share of those places held by answer-key people, empty places counting as misses. Answer keys hold 12 to
            78 people, so on a small one the top 30 cannot reach 100%.
          </Term>
          <Term term="R-precision">the same in the top R, R being the answer key&apos;s size, so no key caps it.</Term>
          <Term term="Latency">
            median and 95th percentile per search, end to end, on one machine and database, without rate-limit waits.
            Only live calls are timed.
          </Term>
          <Term term="Cost per search">
            from the tokens each paid call reported, at list price, or half through Anthropic&apos;s batch API.
          </Term>
        </dl>
        <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
          An evidence quote is always in the record but can mislead: it may drop a &ldquo;not&rdquo; just before it, or
          come from an older note.
        </p>
      </Section>

      <Suspense fallback={null}>
        <StoredResults />
      </Suspense>

      <Section entry={section("tuning")}>
        <Lead>
          Everything was tuned on the {devBriefs.length} dev briefs; the {testBriefs.length} test briefs give the reported
          numbers.
        </Lead>
        <ul className="mt-4 max-w-2xl list-disc space-y-2 pl-5 leading-7 text-muted-foreground">
          <li>
            The parser&apos;s first prompt came from someone who had read the test briefs too; its three clauses not
            traceable to a dev brief were cut before any test run.
          </li>
          <li>
            The criteria check&apos;s rules came from its mistakes on the dev briefs; one example that used a test
            brief&apos;s years was changed before any test score was seen.
          </li>
        </ul>
      </Section>

      <Section entry={section("models")}>
        <Lead>
          {modelName(NOTES_MODEL)} wrote the notes, read them back, and judges its own notes in the judge check. The
          criteria and leak checks are Claude, another family.
        </Lead>
        <ScrollBox label="Which model did what">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">The model behind each job</caption>
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="py-3 pr-4 font-medium">Job</th>
                <th scope="col" className="py-3 font-medium">Model</th>
              </tr>
            </thead>
            <tbody>
              <ModelRow job="Write notes, read them back blind" model={modelName(NOTES_MODEL)} detail="on Hive; the blind reading at temperature 0" />
              <ModelRow job="Leak check of 500 notes" model={modelName(SPOT_CHECK_MODEL)} />
              <ModelRow job="Read a search into criteria" model={modelName(PARSE_MODEL)} detail={`effort ${PARSE_EFFORT}`} />
              <ModelRow job="Criteria check, Full funnel (Haiku) and live search" model={modelName(CHECK_SETTINGS.haiku.model)} detail={`effort ${CHECK_SETTINGS.haiku.effort}, ${CHECK_SETTINGS.haiku.thinking} thinking`} />
              <ModelRow job="Criteria check, Full funnel (Sonnet)" model={modelName(CHECK_SETTINGS.sonnet.model)} detail={`effort ${CHECK_SETTINGS.sonnet.effort}, ${CHECK_SETTINGS.sonnet.thinking} thinking`} />
              <ModelRow
                job="Judge check"
                model={[CHECK_SETTINGS.haiku.model, CHECK_SETTINGS.sonnet.model, NOTES_MODEL].map(modelName).join(", ")}
                detail={`Claude by batch with the pipelines' settings; DeepSeek live, ${JUDGE_HIVE_THINKING.effort}-effort thinking`}
              />
              <ModelRow job="Embed chunks and searches" model={EMBEDDING_MODEL} detail={`Voyage AI, ${EMBEDDING_DIMENSIONS} dimensions`} />
              <ModelRow job="Rerank, in Hybrid + rerank" model={RERANK_MODEL} detail="Voyage AI" />
            </tbody>
          </table>
        </ScrollBox>
        <p className="mt-6 max-w-2xl leading-7 text-muted-foreground">
          Claude&apos;s API here takes no temperature, so a repeat run can differ slightly.
        </p>
        <Suspense fallback={null}>
          <BatchPipelines />
        </Suspense>
      </Section>

      <Section entry={section("logging")}>
        <p className="max-w-2xl leading-7 text-muted-foreground">
          Every search on the <Link href="/search" className="text-primary underline-offset-4 hover:underline">Search page</Link>{" "}
          is logged with the access link&apos;s label, the query, time, outcome, latency and cost. A search refused for a limit
          only adds to the link&apos;s daily refusal count; each link records when it was first and last opened. Nothing
          else about the visitor, not even an IP address, is kept.
        </p>
      </Section>

      <Section entry={section("limits")}>
        <ul className="max-w-2xl list-disc space-y-2 pl-5 leading-7 text-muted-foreground">
          <li>
            One model wrote the notes from a plan, so they are more regular than a real firm&apos;s, and many matches are
            planted, so how common they are means nothing.
          </li>
          <li>
            Code puts every tested fact somewhere in the visible record; a real CRM often lacks it.
          </li>
          <li>
            The parser reads searches into the briefs&apos; own fields, and the title patterns cover every title form in
            the firm: a closer fit than a real CRM would give.
          </li>
          <li>Only hidden facts are tested, never a soft quality such as &ldquo;a strong leader&rdquo;.</li>
          <li>The briefs were drafted with a Claude model, the family that checks people, so their wording may suit it.</li>
          <li>
            The baselines were hardly tuned on the dev briefs; the funnel had a full
            tuning pass.
          </li>
          <li>
            The pipeline comparisons and their intervals were fixed before the test briefs ran (see the{" "}
            <Link href="/" className="text-primary underline-offset-4 hover:underline">Results page</Link>). The{" "}
            {testBriefs.length} test briefs come in {FAMILIES.size} families, each written to one pattern, so they are not
            fully independent.
          </li>
          <li>
            Home field: one person designed the data, approved the briefs and built the funnel. The scores show how the
            methods handle planted mess, not a real firm&apos;s data.
          </li>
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
      Run {run.runId} sent these through the batch API: {run.batchPipelines.join(", ")}.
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
