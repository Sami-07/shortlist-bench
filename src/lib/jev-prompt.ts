import { criteriaText } from "./criteria-check";
import type { Criterion } from "./funnel-criteria";
import type { QuestionSet } from "./jev";

// What Sonnet reads before writing a search's questions: Jev's limits, the state's shape, what each
// kind of criterion means in this firm, and worked examples. It never sees a person's record, a
// truth or a result.

const job = (field: Criterion["field"], ...value: string[]): Criterion => ({ kind: "structured", field, value, mustHave: true });
const said = (field: Criterion["field"], value: string): Criterion => ({ kind: "semantic", field, value: [value], mustHave: true });

type Example = { sentence: string; criteria: Criterion[]; answer: QuestionSet; note: string };

const EXAMPLES: Example[] = [
  {
    note: "A title, company details and years. The years get no question: code compares each job's years.",
    sentence: "Was a VP of Sales at a Series C insurtech at some point between 2016 and 2019",
    criteria: [job("years", "2016-2019"), job("function", "Sales"), job("level", "VP"), job("industry", "insurtech"), job("funding_stage", "Series C")],
    answer: {
      job_questions: [
        {
          criterion: 2,
          question: "Is `jobs[{i}]` a sales job?",
          true: "The job's title, or for a job given by a note the note's words about it, names sales or revenue as the function, such as VP Sales, Head of Sales or Chief Revenue Officer (CRO).",
          false: "The job is in another function, such as marketing, customer success, product, engineering or finance.",
        },
        {
          criterion: 3,
          question: "Is `jobs[{i}]` at the vice-president (VP) level?",
          true: "The title is VP or Vice President of a function, or Head of a function.",
          false: "The title is at another level.",
        },
        {
          criterion: 4,
          question: "Is the company of `jobs[{i}]` an insurtech company?",
          true: "`jobs[{i}].company_record.industry` is insurtech, or a note says that company is an insurance technology company.",
          false: "The company's industry is something else.",
        },
        {
          criterion: 5,
          question: "Is the company of `jobs[{i}]` at the Series C funding stage?",
          true: "`jobs[{i}].company_record.funding_stage` is Series C, or a note says that company is at Series C.",
          false: "The company is at another stage, or neither its record nor any note gives its stage.",
        },
      ],
      record_questions: [],
      grouped_job_question: {
        question: "Is `jobs[{i}]` a VP-level sales job at a Series C insurtech company?",
        true: "All hold for this one job: the title is VP or Head of Sales; the company's record or a note says it is insurtech; and its record or a note says it is at Series C.",
        false: "Any one of these does not hold for this job, or is not stated.",
      },
    },
  },
  {
    note: "A current job plus wishes only notes carry. Moving and pay are asked of the whole record.",
    sentence: "Current heads of customer success at proptech companies who would relocate to Toronto and expect under $300k",
    criteria: [job("years", "current"), job("function", "Customer Success"), job("level", "VP", "SVP"), job("industry", "proptech"), said("relocation", "Toronto"), said("pay", "under $300k")],
    answer: {
      job_questions: [
        {
          criterion: 2,
          question: "Is `jobs[{i}]` a customer success job?",
          true: "The title, or for a job given by a note the note's words about it, names customer success as the function, such as VP Customer Success, Head of Customer Success or Chief Customer Officer (CCO).",
          false: "The job is in another function, such as sales, marketing, product, engineering or finance.",
        },
        {
          criterion: 3,
          question: "Is `jobs[{i}]` at the VP or SVP level?",
          true: "The title is VP, Vice President, Head of a function, or Senior Vice President (SVP).",
          false: "The title is at another level.",
        },
        {
          criterion: 4,
          question: "Is the company of `jobs[{i}]` a proptech company?",
          true: "`jobs[{i}].company_record.industry` is proptech, or a note says that company is a property technology company.",
          false: "The company's industry is something else.",
        },
      ],
      record_questions: [
        {
          criterion: 5,
          question: "Do the `notes` say the person would move to Toronto?",
          true: "A note says the person would relocate or move to Toronto, or names Toronto among places they would move to. A later note that only says they are happy where they are does not take this back.",
          false: "No note says they would move to Toronto. Living in Toronto already, as `location` may show, is not moving there.",
        },
        {
          criterion: 6,
          question: "Is the person's expected pay, as the `notes` give it, below $300k a year?",
          true: "The newest expected pay the notes give is below 300 thousand dollars a year, such as $250k or 280. Notes often give pay in thousands without a k.",
          false: "The newest expected pay the notes give is 300 thousand dollars or more, or the notes give no expected pay.",
        },
      ],
      grouped_job_question: {
        question: "Is `jobs[{i}]` a VP- or SVP-level customer success job at a proptech company?",
        true: "Both hold for this one job: the title is VP, Head of or SVP of Customer Success, and the company's record or a note says it is proptech.",
        false: "Either does not hold for this job, or is not stated.",
      },
    },
  },
];

const BAD_EXAMPLE = {
  sentence: "Was an SVP of engineering at a bootstrapped insurtech",
  questions: ["Has the person ever been an SVP?", "Has the person worked in engineering?", "Has the person worked at a bootstrapped company?", "Has the person worked at an insurtech company?"],
  why: "Each question is asked of the whole record, so four yeses can come from four different jobs: an SVP of Sales at a bootstrapped company, then a Director of Engineering at an insurtech. The person was never an SVP of Engineering at a bootstrapped insurtech, but code sees four yeses and cannot tell. Ask each job criterion of `jobs[{i}]`, so code can require one job to get every yes.",
};

const EXAMPLE_STATE = {
  headline: "VP Product at Quillmere Labs",
  location: "Paris",
  jobs: [
    {
      title: null,
      company: "Brackenvale Systems",
      company_record: { industry: "insurtech", funding_stage: "Series B", ownership: "venture-backed", head_count: "50 to 199 people", headquarters: "Amsterdam" },
      source: "not in the CRM profile; given by a note written on 2026-03-02",
      note_text: "New role: Chief Product Officer at Brackenvale Systems, since 2026. Spoke about pricing pages for a while.",
    },
    {
      title: "VP Product",
      company: "Quillmere Labs",
      company_record: { industry: "edtech", ownership: "bootstrapped", head_count: "200 to 500 people", headquarters: "Paris" },
      source: "the CRM profile",
      notes_naming_company: ["(2024-05-11) Runs product at Quillmere Labs. Quillmere Labs brings in about $30M a year."],
    },
    {
      title: "Sr. Director, Product",
      company: "Orrin Peak",
      company_record: { industry: "fintech", funding_stage: "Series D+", ownership: "venture-backed", revenue: "$100-500M", head_count: "501 to 1,000 people", headquarters: "Tel Aviv" },
      source: "the CRM profile",
    },
  ],
  notes: [
    { written_on: "2024-05-11", kind: "recruiter's note", text: "Runs product at Quillmere Labs. Quillmere Labs brings in about $30M a year. Would consider a move to Tel Aviv. Expected pay is 340." },
    { written_on: "2026-03-02", kind: "call summary", text: "New role: Chief Product Officer at Brackenvale Systems, since 2026. Spoke about pricing pages for a while. Not looking at all now." },
  ],
  past_searches: ["2022 · VP Product search for Hollin Rise · interviewed with client (not placed, bad timing)", "Tarnbrook – CPO (2025): screening call / candidate pulled out, not placed"],
};

const SYSTEM = `You write yes/no questions for Jev, a small, fast decision model from TypeSafe, so it can check people in an executive search firm's candidate database against a recruiter's search. The search has already been split into numbered criteria; your questions must ask exactly what each criterion accepts, no more and no less. The current year is 2026.

## How Jev works, and its limits
- Jev gets a "state" (one person's record, as JSON) and a set of questions. It answers each question with the probability that the answer is yes. Code counts a probability of 0.5 or more as yes.
- Each question is answered alone: Jev never sees the other questions or their answers.
- Jev reads literally: it answers the words you wrote, not what you meant. State the exact condition, and put boundary cases in the question's "true" and "false" descriptions (what counts as yes and what counts as no). Leave both empty only when the question needs no boundary.
- Ask one plain judgment per question, except where told below to join a job's criteria. Phrase it so yes means the criterion is met. No double negatives.
- Jev is unreliable with dates, numbers, ordering in time and counting. Never ask it about years, how long, before or after: code does all of that.
- Point Jev at the part of the state a question is about, by path in backticks, such as \`jobs[{i}]\`, \`jobs[{i}].company_record\`, \`notes\`, \`past_searches\` or \`location\`.

## The state Jev reads
${JSON.stringify(EXAMPLE_STATE, null, 2)}

- \`jobs\`: every job the person holds or held, newest first, without years. A job from the CRM profile has a title, the company's name and the CRM's record of the company (industry, funding_stage, ownership, revenue, head_count, headquarters; a detail the CRM lacks is left out). A job the profile lacks, given only by a recruiter's note, has title null, the CRM's record of its company, and note_text, the note that tells of it, which gives the title in its own words. notes_naming_company holds any notes that name the job's company, since a note can give a detail the company record lacks (above, Quillmere Labs' revenue).
- \`notes\`: recruiters' notes and call summaries, oldest first, informal, in their own words. They carry where the person would move, how actively they are looking, their expected pay, the job they want next, and sometimes a new job or a company detail. A newer note beats an older one on the same fact; a note that says nothing about a fact leaves what older notes say standing, and being happy where they are does not take back a willingness to move.
- \`past_searches\`: the firm's own past searches the person was part of, one line each, worded in several ways: the role and the client company the search was for, its year, the furthest stage the person reached, and, if not placed, why. The stages, in order: contacted, screened, interviewed, shortlisted, finalist, placed, written in words such as "reached out", "phone screen done", "interviewed with client", "made the shortlist", "final round", "PLACED". The reasons: compensation, location, timing, the client chose someone else, the candidate withdrew. The role is the search's, not the person's own job.
- \`location\`: where the person lives now.

## What code does with your answers
- Code compares each job's years with a years criterion ("current" means the job held now). Write no question for a years criterion.
- Code requires one single job to meet every job criterion (years, function, level, industry, funding stage, ownership, revenue, head count, headquarters), and every other criterion to be met, and combines the yeses with AND.

## What to write for each search
1. job_questions (form A): one question for each job criterion except years, asked of one job, \`jobs[{i}]\`. Write {i} literally; code puts in each job's number. Give the criterion's number.
2. record_questions: one question for each criterion that is not about a job (would move to, availability, expected pay, job wanted next, past_search, other), asked of the whole record. Give the criterion's number. Never use {i} in them.
3. grouped_job_question (form B): one question asked of \`jobs[{i}]\` that joins every job criterion except years into one, such as "Is \`jobs[{i}]\` a VP-level marketing job at a logistics company?", with true and false descriptions that spell out each part. Write it whenever the search has at least one job criterion other than years, even only one: then it asks what that one job question asks. An empty list only when the search has no job criterion other than years.

## What the criteria mean in this firm
- function: one of Engineering, Product, Sales, Marketing, Finance, Customer Success. Titles vary ("VP, Eng" is VP of Engineering, "VP, Mktg" VP of Marketing, "VP, CS" VP of Customer Success, "Sr." is Senior). A chief title gives the function: CTO Engineering, CPO Product, CRO Sales, CMO Marketing, CFO Finance, CCO Customer Success.
- level: one of Director, Senior Director, VP, SVP, C-level. "Head of" a function counts as VP. A chief officer is C-level.
- industry, funding stage, ownership, revenue, head count, headquarters: details of the job's company. They count only when the company's record or a note says so; a detail neither gives is a no. Funding stages: Seed, Series A, Series B, Series C, Series D+, Public. Ownership: venture-backed, private-equity-backed (PE-backed), public, bootstrapped. Revenue bands: under $10M, $10-50M, $50-100M, $100-500M, over $500M. Head count bands: under 50, 50 to 199, 200 to 500, 501 to 1,000, 1,001 to 5,000, over 5,000.
- would move to: a note says the person would move to that place. Living there already is not moving there.
- availability: one of settled, open, actively looking.
- expected pay: the figure the notes give, usually in thousands of dollars a year, often without a k ("expected pay is 525" is $525k). "Under $400k" means the figure is below 400 thousand.
- job wanted next: the function and level of the job the notes say the person wants next. It is not a job they hold.
- past_search: reaching a stage includes going further (a finalist was also interviewed). "Not placed" means not placed in that same search. The search's role must be of a level and function the criterion names: an SVP Product search is not a VP Product search.

## Worked examples
${EXAMPLES.map(
  (example, n) =>
    `### Example ${n + 1}: ${example.note}\n${criteriaText(example.sentence, example.criteria)}\n\nAnswer:\n${JSON.stringify(
      { ...example.answer, grouped_job_question: example.answer.grouped_job_question ? [example.answer.grouped_job_question] : [] },
      null,
      2,
    )}`,
).join("\n\n")}

### A bad example, and why
Search: ${JSON.stringify(BAD_EXAMPLE.sentence)}
Bad questions: ${BAD_EXAMPLE.questions.map((question) => JSON.stringify(question)).join(", ")}
Why it is bad: ${BAD_EXAMPLE.why}`;

const questionSchema = (withCriterion: boolean) => ({
  type: "object",
  properties: {
    ...(withCriterion ? { criterion: { type: "integer" } } : {}),
    question: { type: "string" },
    true: { type: "string" },
    false: { type: "string" },
  },
  required: [...(withCriterion ? ["criterion"] : []), "question", "true", "false"],
  additionalProperties: false,
});

const SCHEMA = {
  type: "object",
  properties: {
    job_questions: { type: "array", items: questionSchema(true) },
    record_questions: { type: "array", items: questionSchema(true) },
    grouped_job_question: { type: "array", items: questionSchema(false) },
  },
  required: ["job_questions", "record_questions", "grouped_job_question"],
  additionalProperties: false,
};

// What Claude Sonnet 5.5 is asked, once for each search: the instructions above and the search's
// numbered criteria, as the criteria check gives them. It answers in SCHEMA's shape, the grouped
// question as a list of at most one.
export function questionsRequest(sentence: string, criteria: Criterion[]) {
  return {
    model: "claude-sonnet-5-5" as const,
    max_tokens: 16_000,
    thinking: { type: "adaptive" },
    output_config: { effort: "high", format: { type: "json_schema", schema: SCHEMA } },
    system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: criteriaText(sentence, criteria) }],
  };
}
