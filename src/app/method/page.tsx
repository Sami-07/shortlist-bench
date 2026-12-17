import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { LlmEvalsDetail } from "@/components/llm-evals";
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
import { pipelineLabel, RERANK_DEPTH } from "@/lib/pipelines";
import { formatPercent } from "@/lib/results";
import { EMBEDDING_MODEL, RERANK_MODEL } from "@/lib/voyage";
import storedExample from "@/lib/worked-example.json";
import { WorkedExample } from "@/lib/worked-example";

export const metadata: Metadata = {
  title: "How this was made · Shortlist Bench",
  description: "How the synthetic firm, the right people for each search, the search methods and the scores of Shortlist Bench are made.",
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
        <p className="text-sm font-medium tracking-wide text-primary">How this was made</p>
        <h1 className="mt-4 max-w-3xl text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          How the firm, the right people and the scores are made.
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-8 text-muted-foreground">
          Every person is synthetic, so the truth about each is known. Code decides who fits each search from that truth.
          The search methods see only the messy records a real firm would hold.
        </p>
      </header>

      <Section id="data" title="A synthetic firm">
        <Lead>Code writes the hidden facts about each person first, with no AI, then a messy record from them.</Lead>
        <div className="mt-8 grid gap-3 text-sm leading-6 sm:grid-cols-[1fr_auto_1fr] sm:items-stretch">
          <Box title="Hidden facts" note="No search method sees these">
            Every job held (role, level, company, years), location, where they would move, pay, the job wanted next and
            each past search they were part of. Each company&apos;s industry, funding stage, owner, revenue, size and
            head office.
          </Box>
          <span aria-hidden="true" className="self-center text-center text-muted-foreground">
            <span className="sm:hidden">↓</span>
            <span className="hidden sm:inline">→</span>
          </span>
          <Box title="Visible records" note="All a search method can read">
            Profiles, job histories, company records, a line per past search, and 2 to 4 recruiter notes per person.
          </Box>
        </div>
        <P>
          The firm holds {FULL_SIZE.toLocaleString("en-US")} people, {COMPANY_COUNT.toLocaleString("en-US")} companies
          and {SEARCH_COUNT} past searches. The records are messy on purpose: titles are written many ways, some profiles
          miss the newest job, and some company records lack details. The search methods&apos; database login cannot
          read the hidden facts.
        </P>
      </Section>

      <Section id="notes" title="Recruiter notes, and how they were checked">
        <Lead>
          Code plans each note: its date and the facts it must tell. {deepseek} wrote all 60,555 notes from those plans,
          told to add no fact a search could test.
        </Lead>
        <P>
          The same model then read each note back without its plan, and code compared what it found with the plan. A
          person whose notes lost, added or changed a fact had them written again. {modelName(SPOT_CHECK_MODEL)}, from
          another AI company, also read 500 random notes. An AI reviewer read the 62 it flagged: none contradicts a hidden
          fact, and 2 hint at something the plan did not give.
        </P>
      </Section>

      <Section id="answer-keys" title="Searches and the right people">
        <Lead>
          Each test search is a recruiter&apos;s sentence plus a rule over the hidden facts, written in code. The right
          people are exactly those the rule picks, so no one&apos;s opinion decides them.
        </Lead>
        <P>
          There are {practice} practice searches, used for tuning, and {test} test searches, which give the reported
          numbers. All {BRIEFS.length} were drafted with a Claude model and reviewed by the author. They come in six
          types, each built to trip up a different way of searching, such as a past job in a time window or a fact told
          only in notes.
        </P>
        <P>
          Right people are planted: {formatPercent(PLANT_RATE)} of people are drawn again until they fit one search, or
          nearly fit it but break one condition. The rule still decides who is right: 12 to 78 people per search.
        </P>
      </Section>

      <Section id="example" title="One person, start to finish">
        <Lead>
          {example.person.name}, synthetic like everyone here, fits a search because of a hidden fact. The profile does not
          show it; one note does.
        </Lead>
        <WorkedExampleView example={example} />
        <p className="mt-4 max-w-2xl text-sm leading-6 text-muted-foreground">
          As of {formatDate(example.madeAt)}. Cases like this led criteria search to read jobs from notes, so its finding
          this person is no surprise.
        </p>
      </Section>

      <Section id="pipelines" title="The search methods">
        <Lead>Each method turns the sentence into up to {DEPTH} ranked people.</Lead>
        <dl className="mt-6 max-w-3xl space-y-4 leading-7 text-muted-foreground">
          <Term term={pipelineLabel("keyword")}>
            finds records with the same words as the search, ranked with BM25, the usual search-engine method.
          </Term>
          <Term term={`${pipelineLabel("vector")} (vector search)`}>
            finds the parts of a record closest in meaning to the search, using Voyage&apos;s {EMBEDDING_MODEL}.
          </Term>
          <Term term={pipelineLabel("hybrid")}>keyword and meaning search together, their rankings merged.</Term>
          <Term term={pipelineLabel("hybrid_rerank")}>
            an AI model, Voyage&apos;s {RERANK_MODEL}, reads each whole record in hybrid search&apos;s top{" "}
            {RERANK_DEPTH} and reorders them.
          </Term>
          <Term term={pipelineLabel("funnel")}>
            {modelName(PARSE_MODEL)} splits the sentence into criteria, such as level, years and industry. One search runs
            over jobs, counting a job only a note names; another runs over notes by meaning. Their rankings are merged. It
            differs from hybrid search in several steps at once, so its gain cannot be put down to one of them.
          </Term>
          <Term term={`${pipelineLabel("funnel")} + AI check`}>
            criteria search, then {haiku} or {deepseek} checks one person at a time against each criterion, quoting the
            record. A pass whose quote code cannot find in the record becomes a fail. People who meet every requirement
            come first. It keeps reading in pages of{" "}
            {adaptive.pageSize} until {adaptive.pageSize * adaptive.emptyPages} people in a row fail, up to{" "}
            {adaptive.depth.toLocaleString("en-US")}; live search checks only the first {fixed.depth}, to answer in
            seconds. Each run splits the sentence into criteria itself, and the same sentence can be read differently each
            time, so the two AI-checked methods can check different criteria for the same search.
          </Term>
        </dl>
        <P>
          A quote found in the record can still mislead: it may drop a &ldquo;not&rdquo; just before it, or come from an
          older note.
        </P>
      </Section>

      <Section id="tuning" title="Practice and test searches">
        <Lead>
          Everything was tuned on the {practice} practice searches; the {test} test searches give the reported numbers.
        </Lead>
        <ul className="mt-4 max-w-2xl list-disc space-y-2 pl-5 leading-7 text-muted-foreground">
          <li>Criteria search had a full tuning pass; the other methods were hardly tuned.</li>
          <li>
            The first prompt for splitting a search into criteria was written by someone who had read the test searches
            too. The parts not traceable to a practice search were removed before it ran on any test search.
          </li>
          <li>
            One example in the AI check&apos;s prompt used a test search&apos;s years. It was changed before the check ran
            on any test search.
          </li>
          <li>
            The four comparisons on the{" "}
            <Link href="/results" className="text-primary underline-offset-4 hover:underline">Results page</Link> were
            fixed before any test search ran.
          </li>
        </ul>
      </Section>

      <Suspense fallback={null}>
        <StoredAgreement />
      </Suspense>

      <Section id="models" title="Which AI model did what">
        <P>
          {deepseek} wrote the notes, read them back, and checks people in {pipelineLabel("full_funnel_deepseek")}, so it
          checks notes it wrote. {haiku} splits searches into criteria, checks people in{" "}
          {pipelineLabel("full_funnel_haiku")} and live search, and gave the second opinion on the notes. Voyage AI&apos;s
          models do meaning search and reranking. Claude&apos;s API here takes no temperature setting, so a repeat run can
          differ slightly.
        </P>
      </Section>

      <Section id="logging" title="Live searches are logged">
        <P>
          Every search on the <Link href="/search" className="text-primary underline-offset-4 hover:underline">Search page</Link>{" "}
          is logged with the access link&apos;s label, the search, the time, the outcome, how long it took and its cost.
          Nothing else about the visitor, not even an IP address, is kept.
        </P>
      </Section>

      <Section id="limits" title="Known limits">
        <ul className="max-w-2xl list-disc space-y-2 pl-5 leading-7 text-muted-foreground">
          <li>
            The firm is synthetic and many right people are planted, so how common they are means nothing. One model wrote
            the notes from a plan, so they are more regular than a real firm&apos;s.
          </li>
          <li>Every tested fact is somewhere in the visible records; a real firm&apos;s records often lack it.</li>
          <li>
            Criteria search splits searches into the same fields the test searches use, and its title rules cover every
            title in the firm: a closer fit than a real firm&apos;s database would give.
          </li>
          <li>Only hidden facts are tested, never a soft quality such as &ldquo;a strong leader&rdquo;.</li>
          <li>The searches were drafted with a Claude model, the family that checks people, so their wording may suit it.</li>
          <li>
            The {test} test searches come in six types, each written to one pattern, so they are not fully independent.
          </li>
          <li>
            One person designed the data, approved the searches and built criteria search. The scores show how the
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
  const { run, judges, failed } = await loadMethodData(siteDatabase);
  if (failed) {
    return (
      <p role="status" className="mt-20 max-w-2xl rounded-lg border p-4 leading-7 sm:mt-24">
        The stored results could not be loaded, so this page leaves them out for now. Everything else on it is fixed text.
      </p>
    );
  }
  return (
    <>
      {run && run.agreement.length > 0 && (
        <Section id="check-agreement" title="How often the AI check is right">
          <CheckAgreement run={run} />
        </Section>
      )}
      {judges.length > 0 && (
        <Section id="llm-evals" title="Which AI model reads a record best? (LLM evals)">
          <LlmEvalsDetail judges={judges} />
        </Section>
      )}
    </>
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
