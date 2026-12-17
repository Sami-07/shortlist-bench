import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { CheckAgreement, modelName } from "@/components/method-results";
import { WorkedExampleView } from "@/components/worked-example-view";
import { DEPTH } from "@/lib/bench";
import { BRIEFS } from "@/lib/briefs";
import { CHECK_SETTINGS } from "@/lib/criteria-check";
import { siteDatabase } from "@/lib/db";
import { COMPANY_COUNT, FULL_SIZE, PLANT_RATE, SEARCH_COUNT } from "@/lib/firm";
import { formatDate } from "@/lib/format";
import { REVIEWS } from "@/lib/full-funnel";
import { PARSE_MODEL } from "@/lib/funnel-criteria";
import { loadMethodData } from "@/lib/method";
import { NOTES_MODEL } from "@/lib/notes-hive";
import { SPOT_CHECK_MODEL } from "@/lib/notes-spot-check";
import { RERANK_DEPTH } from "@/lib/pipelines";
import { formatPercent } from "@/lib/results";
import { EMBEDDING_MODEL, RERANK_MODEL } from "@/lib/voyage";
import storedExample from "@/lib/worked-example.json";
import { WorkedExample } from "@/lib/worked-example";

export const metadata: Metadata = {
  title: "Method · Shortlist Bench",
  description: "How the fictional firm, its answer keys, the search pipelines and the scores of Shortlist Bench are made.",
};

const example = WorkedExample.parse(storedExample);
const practice = BRIEFS.filter((brief) => brief.set === "dev").length;
const test = BRIEFS.filter((brief) => brief.set === "test").length;
const deepseek = modelName(NOTES_MODEL);
const haiku = modelName(CHECK_SETTINGS.haiku.model);
const { adaptive, fixed } = REVIEWS;

export default function MethodPage() {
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

      <Section id="data" title="A made-up firm">
        <Lead>Code writes the truth first, with no model, then a messy record from it.</Lead>
        <div className="mt-8 grid gap-3 text-sm leading-6 sm:grid-cols-[1fr_auto_1fr] sm:items-stretch">
          <Box title="Hidden facts" note="Never read by a pipeline">
            Every job held (function, level, company, years), location, where they would move, pay, the job wanted
            next and each past-search candidacy. Each company&apos;s industry, funding stage, ownership, revenue, head
            count and headquarters.
          </Box>
          <span aria-hidden="true" className="self-center text-center text-muted-foreground">
            <span className="sm:hidden">↓</span>
            <span className="hidden sm:inline">→</span>
          </span>
          <Box title="Visible record" note="All a pipeline can read">
            Profiles, work-history rows, the CRM&apos;s company records, a line per past-search candidacy, and 2 to 4
            recruiter notes per person.
          </Box>
        </div>
        <P>
          The firm holds {FULL_SIZE.toLocaleString("en-US")} people, {COMPANY_COUNT.toLocaleString("en-US")} companies
          and {SEARCH_COUNT} past searches. The record is messy on purpose: titles are written many ways, some profiles
          miss the newest job, and some company records lack details. The pipelines&apos; database login cannot read
          the hidden facts.
        </P>
      </Section>

      <Section id="notes" title="Notes, and how they were checked">
        <Lead>
          Code plans each note: its date and the hidden facts it must tell. {deepseek} wrote all 60,555 notes from those
          plans, told to add no fact a brief could test.
        </Lead>
        <P>
          The same model then read each note back blind, without its plan, and code compared what it found with the
          plan. A person whose notes lost, added or changed a fact was written again. As a second opinion,{" "}
          {modelName(SPOT_CHECK_MODEL)}, from another model family, read 500 random notes. An LLM reviewer read the 62
          it flagged: none contradicts a hidden fact, and 2 hint at something the plan did not give.
        </P>
      </Section>

      <Section id="answer-keys" title="Briefs and answer keys">
        <Lead>
          A brief is a recruiter&apos;s sentence plus a rule over the hidden facts, written in code. Its answer key is
          exactly the people the rule selects, so no one&apos;s judgement decides it.
        </Lead>
        <P>
          There are {practice} practice briefs, used for tuning, and {test} test briefs, which give the reported numbers.
          All {BRIEFS.length} were drafted with a Claude model and reviewed by the author. They come in six families, each
          built to trip up a different way of searching, such as a past job in a time window or a fact told only in
          notes.
        </P>
        <P>
          Matches are planted: {formatPercent(PLANT_RATE)} of people are drawn again until they fit one brief, as a match
          or as a near-miss that breaks one condition. The rule still decides the answer key, which holds 12 to 78
          people per brief.
        </P>
      </Section>

      <Section id="example" title="A worked example">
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

      <Section id="pipelines" title="The pipelines">
        <Lead>Each pipeline turns the sentence into up to {DEPTH} ranked people.</Lead>
        <dl className="mt-6 max-w-3xl space-y-4 leading-7 text-muted-foreground">
          <Term term="Keyword">
            full-text search over every part of a record (the profile, each note, each past-search line), scored with
            BM25, the ranking search engines use by default.
          </Term>
          <Term term="Vector">
            each part is embedded with Voyage&apos;s {EMBEDDING_MODEL}, and a person scores by their part closest in
            meaning to the sentence.
          </Term>
          <Term term="Hybrid">Keyword&apos;s and Vector&apos;s rankings merged by reciprocal rank fusion.</Term>
          <Term term="Hybrid + rerank">
            Hybrid&apos;s top {RERANK_DEPTH}, reordered by Voyage&apos;s {RERANK_MODEL} reading each whole record.
          </Term>
          <Term term="Funnel retrieval">
            {modelName(PARSE_MODEL)} splits the sentence into criteria, such as level, years and industry. Two searches
            run side by side: one over jobs, the work-history rows joined to the CRM&apos;s company records, counting a
            job that only a note names; one over notes, which is Vector with no filter. Their rankings are merged. It is
            a separate design from Hybrid, so its gain over Hybrid mixes several steps.
          </Term>
          <Term term="Full funnel (Haiku) and Full funnel (DeepSeek)">
            Funnel retrieval, then an AI check of one person at a time by {haiku} or {deepseek}: it reads the whole
            record and passes or fails each criterion with a quote. Code looks for the quote in the record, and a pass
            whose quote is not there becomes a fail. People who pass every must-have come first. The check reads on in
            pages of {adaptive.pageSize} until {adaptive.pageSize * adaptive.emptyPages} people in a row fail, up to{" "}
            {adaptive.depth.toLocaleString("en-US")}; live search checks only the first {fixed.depth}, to answer in
            seconds. Each search reads the sentence into criteria itself, and a sentence can be read differently from one
            search to the next, so the two full funnels can check different criteria for the same brief.
          </Term>
        </dl>
        <P>
          A verified quote can still mislead: it may drop a &ldquo;not&rdquo; just before it, or come from an older
          note.
        </P>
      </Section>

      <Section id="metrics" title="Metrics">
        <dl className="max-w-3xl space-y-3 leading-7 text-muted-foreground">
          <Term term={`Recall in top ${DEPTH}`}>the share of the answer key in the first {DEPTH} results.</Term>
          <Term term="Precision in top 10 and top 30">
            the share of those places held by answer-key people. On an answer key of 12, the top 30 cannot reach 100%.
          </Term>
          <Term term="R-precision">the same in the top R, R being the answer key&apos;s size, so no key caps it.</Term>
          <Term term="Time">
            the median per search, end to end on one machine, without waits for providers&apos; rate limits. Only live
            calls are timed.
          </Term>
          <Term term="Cost per search">
            from the tokens each paid call reported, at list price, or half that through a batch API.
          </Term>
        </dl>
      </Section>

      <Section id="tuning" title="Practice and test briefs">
        <Lead>
          Everything was tuned on the {practice} practice briefs; the {test} test briefs give the reported numbers.
        </Lead>
        <ul className="mt-4 max-w-2xl list-disc space-y-2 pl-5 leading-7 text-muted-foreground">
          <li>The funnel had a full tuning pass; the other methods were hardly tuned.</li>
          <li>
            The parser&apos;s first prompt was written by someone who had read the test briefs too. The parts not
            traceable to a practice brief were removed before the parser ran on any test brief.
          </li>
          <li>
            One example in the check&apos;s prompt used a test brief&apos;s years. It was changed before the check ran on
            any test brief.
          </li>
          <li>
            The four comparisons on the{" "}
            <Link href="/" className="text-primary underline-offset-4 hover:underline">Results page</Link> were fixed
            before any test brief ran.
          </li>
        </ul>
      </Section>

      <Suspense fallback={null}>
        <StoredAgreement />
      </Suspense>

      <Section id="models" title="Which model did what">
        <P>
          {deepseek} wrote the notes, read them back, and checks people in Full funnel (DeepSeek), so it checks notes it
          wrote. {haiku} reads searches into criteria, checks people in Full funnel (Haiku) and live search, and gave the
          second opinion on the notes. Voyage AI embeds and reranks. Claude&apos;s API here takes no temperature, so a
          repeat run can differ slightly.
        </P>
      </Section>

      <Section id="logging" title="Live searches are logged">
        <P>
          Every search on the <Link href="/search" className="text-primary underline-offset-4 hover:underline">Search page</Link>{" "}
          is logged with the access link&apos;s label, the query, time, outcome, latency and cost. Nothing else about the
          visitor, not even an IP address, is kept.
        </P>
      </Section>

      <Section id="limits" title="Known limits">
        <ul className="max-w-2xl list-disc space-y-2 pl-5 leading-7 text-muted-foreground">
          <li>
            The firm is invented and many matches are planted, so how common they are means nothing. One model wrote the
            notes from a plan, so they are more regular than a real firm&apos;s.
          </li>
          <li>Every tested fact is somewhere in the visible record; a real firm&apos;s record often lacks it.</li>
          <li>
            The parser reads searches into the briefs&apos; own fields, and the funnel&apos;s title rules cover every
            title in the firm: a closer fit than a real CRM would give.
          </li>
          <li>Only hidden facts are tested, never a soft quality such as &ldquo;a strong leader&rdquo;.</li>
          <li>The briefs were drafted with a Claude model, the family that checks people, so their wording may suit it.</li>
          <li>
            The {test} test briefs come in six families, each written to one pattern, so they are not fully independent.
          </li>
          <li>
            Home field: one person designed the data, approved the briefs and built the funnel. The scores show how the
            methods handle planted mess, not a real firm&apos;s data.
          </li>
        </ul>
      </Section>

      <p className="mt-20 max-w-2xl border-t pt-8 leading-7 text-muted-foreground sm:mt-24">
        The full detail is in the{" "}
        <a href="https://github.com/Sami-07/shortlist-bench/tree/main/docs" className="text-primary underline-offset-4 hover:underline">
          docs folder on GitHub
        </a>
        .
      </p>
    </main>
  );
}

// Read on every request, so a newly published run appears without a redeploy.
async function StoredAgreement() {
  await connection();
  const { run, failed } = await loadMethodData(siteDatabase);
  if (failed) {
    return (
      <p role="status" className="mt-20 max-w-2xl rounded-lg border p-4 leading-7 sm:mt-24">
        The stored results could not be loaded, so this page leaves them out for now. Everything else on it is fixed text.
      </p>
    );
  }
  if (!run || run.agreement.length === 0) return null;
  return (
    <Section id="check-agreement" title="How often the check agrees">
      <CheckAgreement run={run} />
    </Section>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="mt-20 scroll-mt-8 sm:mt-24">
      <h2 id={`${id}-heading`} className="mb-4 text-2xl font-semibold tracking-tight">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Lead({ children }: { children: ReactNode }) {
  return <p className="max-w-2xl text-lg leading-8">{children}</p>;
}

function P({ children }: { children: ReactNode }) {
  return <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">{children}</p>;
}

function Term({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="inline font-medium text-foreground">{term}: </dt>
      <dd className="inline">{children}</dd>
    </div>
  );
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
