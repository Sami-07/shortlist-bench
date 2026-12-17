import nextEnv from "@next/env";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { sql } from "kysely";
import { z } from "zod";
import { answerKey, readRun, tallyAccepted } from "../src/lib/bench";
import { CHECK_SETTINGS, MessageReply, SCHEMA_PROMPT_ALLOWANCE } from "../src/lib/criteria-check";
import { connectDatabase, type PipelineDatabase } from "../src/lib/db";
import { readDatabaseUrl, readProviderEnv } from "../src/lib/env";
import type { Criterion } from "../src/lib/funnel-criteria";
import { ANTHROPIC_VERSION, LostRequestError, sendWithRetry } from "../src/lib/http";
import {
  accepts,
  askJev,
  FrozenQuestions,
  JEV_MODEL,
  jevBody,
  QuestionSet,
  readStates,
  requestQuestions,
  SavedJev,
  sha256,
  THRESHOLD,
  verdicts,
  type Answers,
  type PersonState,
} from "../src/lib/jev";
import { questionsRequest } from "../src/lib/jev-prompt";
import judgeQuestionsFile from "../src/lib/jev-questions-judge.json";
import testQuestionsFile from "../src/lib/jev-questions-test.json";
import { readJudgeCases } from "../src/lib/judge-pairs";
import { compareJudges, JEV_CHECK_CAVEATS, JUDGE_CHECK_MEANING, JudgedPair, scoreJudge, StoredJudge } from "../src/lib/judge-score";
import { JUDGE_SEARCHES } from "../src/lib/judge-searches";
import { anthropicCostUsd } from "../src/lib/prices";
import { JevOnRun } from "../src/lib/results";
import { SearchDetail } from "../src/lib/search-detail";
import { paidCall, usd, type Job } from "../src/lib/spend";

// The Jev check (docs/jev-check.md): Jev 1.16 answers questions Claude Sonnet 5.5 wrote for each
// search, and code combines the answers, on two sets of people. "judge" is the judge check's 474
// pairs; "test" is everyone the Haiku full funnel's check read in a run's 30 test searches, with
// that check's criteria. Every reply is saved in .checks/jev/, and a saved answer to the same
// request is never paid for again. --score and --store make no paid call.

const USAGE =
  "Usage: pnpm jev --questions judge|test --budget D [--run N]\n" +
  "       pnpm jev --ask jev|haiku --set judge|test --budget D [--run N]\n" +
  "       pnpm jev --score --run N\n" +
  "       pnpm jev --store --run N\n" +
  "  --questions  Claude Sonnet 5.5 writes each search's questions into .checks/jev/questions-<set>.json, to read and freeze by hand\n" +
  "  --ask        asks Jev, or Claude Haiku 5.5 (judge set only), the frozen questions about every person\n" +
  "  --score      scores the saved replies; writes Jev's judge check run to .checks/judge/judge-jev.json for pnpm judge --store,\n" +
  "               and its totals on run N's test searches to .checks/jev/test-totals.json\n" +
  "  --store      saves Jev's totals on run N's test searches in that run's settings\n" +
  "  --run        the run whose Haiku full funnel gives the test set's searches and people";

const FOLDER = ".checks/jev";
// The frozen questions the published numbers come from.
const FROZEN = { judge: FrozenQuestions.parse(judgeQuestionsFile), test: FrozenQuestions.parse(testQuestionsFile) };
// Calls in flight at once.
const AT_ONCE = 8;
const HAIKU = CHECK_SETTINGS.haiku;

const { values: args } = parseArgs({
  options: {
    questions: { type: "string" },
    ask: { type: "string" },
    set: { type: "string" },
    score: { type: "boolean" },
    store: { type: "boolean" },
    budget: { type: "string" },
    run: { type: "string" },
  },
});
const runId = args.run === undefined ? null : Number(args.run);
const budget = Number(args.budget);
const set = args.questions ?? args.set;
if ([args.questions !== undefined, args.ask !== undefined, args.score, args.store].filter(Boolean).length !== 1) quit("Give exactly one of --questions, --ask, --score and --store.");
if ((args.questions !== undefined || args.ask !== undefined) && !(set === "judge" || set === "test")) quit("The set must be judge or test.");
if ((args.questions !== undefined || args.ask !== undefined) && !(budget > 0)) quit("Give a --budget above 0.");
if (args.ask !== undefined && !(args.ask === "jev" || (args.ask === "haiku" && set === "judge"))) quit("--ask takes jev, or haiku with --set judge.");
if (runId !== null && !Number.isInteger(runId)) quit("--run takes a run's id.");
if ((set === "test" || args.score || args.store) && runId === null) quit("The test set needs --run.");

nextEnv.loadEnvConfig(process.cwd(), true);
const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", process.env);
if (!ownerUrl.ok || !pipelineUrl.ok) quit([ownerUrl, pipelineUrl].flatMap((env) => (env.ok ? [] : [env.problem])).join("\n"));
const owner = connectDatabase(ownerUrl.value);
const pipeline = connectDatabase<PipelineDatabase>(pipelineUrl.value);

// One person asked about one search. truth and evidence are the judge set's, for its pairs.
type Asked = { id: string; searchId: string; sentence: string; personId: number; criteria: Criterion[]; questions: QuestionSet; judge?: { truth: boolean[]; evidence: JudgedPair["evidence"][] } };

// Claude Haiku 5.5 given Jev's questions, the grouped one left out, to see how much of Jev's
// score the questions give. Its yes or no counts as 1 or 0 and is combined by the same code.
const HaikuReply = z.object({ answers: z.array(z.object({ key: z.string(), yes: z.boolean() })) });
const SavedHaiku = z.object({
  id: z.string(),
  ok: z.boolean(),
  answers: z.record(z.string(), z.number()).nullable(),
  costUsd: z.number(),
  latencyMs: z.number(),
  problem: z.string().nullable(),
  raw: z.unknown(),
});
type SavedHaiku = z.infer<typeof SavedHaiku>;
const HAIKU_SYSTEM =
  "You answer yes/no questions about one person's record in an executive search firm's CRM. The record is JSON. Answer each question on its own, from the record only, using its description of what counts as yes and what counts as no. A question about `jobs[N]` is about that one job. The current year is 2026. Give every question's key with yes true or false.";
const HAIKU_SCHEMA = {
  type: "object",
  properties: {
    answers: {
      type: "array",
      items: { type: "object", properties: { key: { type: "string" }, yes: { type: "boolean" } }, required: ["key", "yes"], additionalProperties: false },
    },
  },
  required: ["answers"],
  additionalProperties: false,
};

try {
  if (args.questions !== undefined) {
    const searches = set === "judge" ? JUDGE_SEARCHES.map(({ id, sentence, criteria }) => ({ id, sentence, criteria })) : await testSearches();
    const apiKey = providerKey();
    const job: Job = { name: `jev-questions-${set}`, budgetUsd: budget, log: console.log };
    const Written = z.object({
      job_questions: QuestionSet.shape.job_questions,
      record_questions: QuestionSet.shape.record_questions,
      grouped_job_question: z.array(QuestionSet.shape.job_questions.element.omit({ criterion: true })).max(1),
    });
    const written: Record<string, QuestionSet> = {};
    for (let i = 0; i < searches.length; i += 4) {
      await Promise.all(
        searches.slice(i, i + 4).map(async (search) => {
          const reply = await askClaude(apiKey, job, questionsRequest(search.sentence, search.criteria));
          if (reply.text === null) throw new Error(`The questions for ${search.id} were not written: ${reply.problem}`);
          const parsed = Written.parse(JSON.parse(reply.text));
          written[search.id] = { ...parsed, grouped_job_question: parsed.grouped_job_question[0] ?? null };
        }),
      );
    }
    const path = `${FOLDER}/questions-${set}.json`;
    await mkdir(FOLDER, { recursive: true });
    await writeFile(path, JSON.stringify({ model: "claude-sonnet-5-5", effort: "high (adaptive thinking)", frozenAt: new Date().toISOString(), searches: written }, null, 2));
    console.log(`Wrote ${searches.length} searches' questions to ${path}. Read them against each search before freezing them in src/lib/.`);
  } else if (args.ask !== undefined) {
    const asked = set === "judge" ? await judgeSet() : await testSet();
    const states = await readStates(pipeline, asked.map((one) => one.personId));
    const folder = `${FOLDER}/${set}-${args.ask}`;
    await mkdir(folder, { recursive: true });
    const job: Job = { name: `jev-${set}-${args.ask}`, budgetUsd: budget, log: console.log, quiet: true };
    const jevKey = args.ask === "jev" ? process.env.TYPESAFE_API_KEY?.trim() : undefined;
    if (args.ask === "jev" && !jevKey) quit("TYPESAFE_API_KEY is not set");
    const anthropicKey = args.ask === "haiku" ? providerKey() : "";
    let costUsd = 0;
    let notOk = 0;
    for (let i = 0; i < asked.length; i += AT_ONCE) {
      await Promise.all(
        asked.slice(i, i + AT_ONCE).map(async (one) => {
          const person = stateOf(states, one.personId);
          const path = `${folder}/${one.id}.json`;
          if (jevKey) {
            const body = jevBody(person, one.questions);
            const saved = SavedJev.safeParse(await readJson(path));
            if (saved.success && saved.data.ok && saved.data.requestHash === sha256(body)) return;
            const reply = await askJev({ fetch, apiKey: jevKey, ledger: owner, job }, one.id, body);
            costUsd += reply.costUsd;
            if (!reply.ok) notOk += 1;
            await writeFile(path, JSON.stringify(reply, null, 2));
          } else {
            const saved = SavedHaiku.safeParse(await readJson(path));
            if (saved.success && saved.data.ok) return;
            const questions = haikuQuestions(person, one.questions);
            const reply = await askClaude(anthropicKey, job, haikuRequest(person, questions));
            const answers = reply.text === null ? null : HaikuReply.safeParse(safeJson(reply.text));
            const values = answers?.success ? Object.fromEntries(answers.data.answers.map((answer) => [answer.key, answer.yes ? 1 : 0])) : null;
            const ok = values !== null && Object.keys(questions).every((key) => values[key] !== undefined);
            costUsd += reply.costUsd;
            if (!ok) notOk += 1;
            const out: SavedHaiku = { id: one.id, ok, answers: values, costUsd: reply.costUsd, latencyMs: reply.latencyMs, problem: ok ? null : (reply.problem ?? "the reply did not answer every question"), raw: reply.raw };
            await writeFile(path, JSON.stringify(out, null, 2));
          }
        }),
      );
    }
    console.log(`Asked ${args.ask} about ${asked.length} people (${set} set) for ${usd(costUsd)}; ${notOk} got no full answer and are asked again on the next run.`);
  } else if (args.score) {
    const judge = await scoreJudgeSet();
    await mkdir(".checks/judge", { recursive: true });
    await writeFile(".checks/judge/judge-jev.json", JSON.stringify(judge, null, 2));
    const { score, sameQuestions } = judge;
    console.log(
      `Judge check, ${score.pairs} pairs: Jev ${score.accuracy.count} right, ${score.falsePass.count} of ${score.falsePass.of} wrongly yes, ` +
        `${score.falseFail.count} of ${score.falseFail.of} wrongly no, ${score.nearMissesLetThrough.count} of ${score.nearMissesLetThrough.of} near-misses let through, ${judge.score.noVerdict} with no verdict.`,
    );
    if (sameQuestions) {
      const same = sameQuestions.score;
      console.log(
        `  Claude Haiku 5.5 on the same questions: ${same.accuracy.count} right, ${same.falsePass.count} wrongly yes, ${same.falseFail.count} wrongly no; ` +
          `sign test against Jev p = ${sameQuestions.comparison.pValue.toFixed(4)}.`,
      );
    }
    console.log(`  Saved to .checks/judge/judge-jev.json for pnpm judge --store.`);
    const test = await scoreTestSet();
    printTest(test);
    await writeFile(`${FOLDER}/test-totals.json`, JSON.stringify(test, null, 2));
    console.log(`  Saved to ${FOLDER}/test-totals.json; pnpm jev --store --run ${runId} saves the same in the run.`);
  } else if (args.store && runId !== null) {
    const jev = await scoreTestSet();
    printTest(jev);
    await owner.updateTable("bench.run").set({ settings: sql`settings || ${JSON.stringify({ jev: JevOnRun.parse(jev) })}::jsonb` }).where("id", "=", runId).execute();
    console.log(`Saved Jev's totals in run ${runId}'s settings.`);
  }
} finally {
  await Promise.all([owner.destroy(), pipeline.destroy()]);
}

// The judge check's calls, each person against one search's criteria, with their truth.
async function judgeSet(): Promise<Asked[]> {
  const { cases } = await readJudgeCases(owner);
  return cases.map((judgeCase) => {
    const search = JUDGE_SEARCHES.find((known) => known.id === judgeCase.searchId);
    const questions = FROZEN.judge.searches[judgeCase.searchId];
    if (!search || !questions) throw new Error(`Search ${judgeCase.searchId} has no frozen questions`);
    return {
      id: `${judgeCase.searchId}-${judgeCase.personId}`,
      searchId: search.id,
      sentence: search.sentence,
      personId: judgeCase.personId,
      criteria: search.criteria,
      questions,
      judge: { truth: judgeCase.truth, evidence: judgeCase.evidence },
    };
  });
}

// The run's test searches as the Haiku full funnel read them, and everyone its check read.
async function testSearches(): Promise<{ id: string; sentence: string; criteria: Criterion[]; checked: SearchDetail["checked"] }[]> {
  if (runId === null) throw new Error("The test set needs a run");
  const run = await readRun(owner, runId);
  if (!run) throw new Error(`Run ${runId} does not exist`);
  const settings = run.settings;
  const rows = await owner.selectFrom("bench.result").select(["brief_id", "detail"]).where("run_id", "=", runId).where("pipeline", "=", "full_funnel_haiku").orderBy("brief_id").execute();
  return rows.map((row) => {
    const brief = settings.briefs.find((known) => known.id === row.brief_id);
    if (!brief || brief.set !== "test") throw new Error(`Run ${runId}'s search ${row.brief_id} is not a test search`);
    const detail = SearchDetail.parse(row.detail);
    return { id: row.brief_id, sentence: brief.sentence, criteria: detail.criteria, checked: detail.checked };
  });
}

async function testSet(): Promise<Asked[]> {
  return (await testSearches()).flatMap((search) => {
    const questions = FROZEN.test.searches[search.id];
    if (!questions) throw new Error(`Search ${search.id} has no frozen questions`);
    return search.checked.map((person) => ({ id: `${search.id}-${person.personId}`, searchId: search.id, sentence: search.sentence, personId: person.personId, criteria: search.criteria, questions }));
  });
}

function stateOf(states: Map<number, PersonState>, personId: number): PersonState {
  const person = states.get(personId);
  if (!person) throw new Error(`Person ${personId} has no state`);
  return person;
}

// Jev's saved answers to this exact request, or null when the request got no full answer. A reply
// to any other request, such as one built from a changed record or question, stops the scoring.
async function savedJevAnswers(which: "judge" | "test", one: Asked, person: PersonState): Promise<{ answers: Answers | null; saved: SavedJev }> {
  const saved = SavedJev.parse(await readJson(`${FOLDER}/${which}-jev/${one.id}.json`));
  if (saved.requestHash !== sha256(jevBody(person, one.questions))) throw new Error(`The saved reply for ${one.id} was to another request than this code builds`);
  return { answers: saved.ok ? saved.answers : null, saved };
}

// One pair per criterion of each call, its verdict from the answers combined in code, or null
// when the call got no full answer.
function pairsOf(one: Asked, person: PersonState, answers: Answers | null): JudgedPair[] {
  const given = answers === null ? null : verdicts(one.criteria, person.items, answers);
  return one.criteria.map((criterion, k) => {
    const truth = one.judge?.truth[k];
    const evidence = one.judge?.evidence[k];
    if (truth === undefined || evidence === undefined) throw new Error(`${one.id} has no truth for criterion ${k + 1}`);
    return { searchId: one.searchId, personId: one.personId, criterion: k, field: criterion.field, evidence, truth, verdict: given?.[k] ?? null, unproven: false };
  });
}

async function scoreJudgeSet() {
  const asked = await judgeSet();
  const states = await readStates(pipeline, asked.map((one) => one.personId));
  const jevPairs: JudgedPair[] = [];
  const haikuPairs: JudgedPair[] = [];
  const replies: SavedJev[] = [];
  for (const one of asked) {
    const person = stateOf(states, one.personId);
    const { answers, saved } = await savedJevAnswers("judge", one, person);
    replies.push(saved);
    jevPairs.push(...pairsOf(one, person, answers));
    const haiku = SavedHaiku.parse(await readJson(`${FOLDER}/judge-haiku/${one.id}.json`));
    haikuPairs.push(...pairsOf(one, person, haiku.ok ? haiku.answers : null));
  }
  const latencies = replies.flatMap((reply) => (reply.latencyMs === null ? [] : [reply.latencyMs])).sort((a, b) => a - b);
  const percentile = (share: number) => latencies[Math.min(latencies.length - 1, Math.ceil(share * latencies.length) - 1)] ?? 0;
  const ok = replies.filter((reply) => reply.ok).length;
  const run = {
    judge: "jev" as const,
    model: JEV_MODEL,
    settings: { model: JEV_MODEL, threshold: THRESHOLD, questions: "src/lib/jev-questions-judge.json", questionsBy: FROZEN.judge.model, api: "live" },
    thinking: "none",
    calls: asked.length,
    outcomes: { checked: ok, refused: 0, cut_off: 0, failed: asked.length - ok },
    costUsd: replies.reduce((sum, reply) => sum + reply.costUsd, 0),
    latencyMs: latencies.length === 0 ? null : { median: percentile(0.5), p90: percentile(0.9) },
    score: scoreJudge(jevPairs),
    meaning: JUDGE_CHECK_MEANING,
    caveats: JEV_CHECK_CAVEATS,
    sameQuestions: { model: HAIKU.model, thinking: `${HAIKU.thinking} thinking at ${HAIKU.effort} effort`, score: scoreJudge(haikuPairs), comparison: compareJudges(jevPairs, haikuPairs) },
    pairs: jevPairs,
  };
  // The shape pnpm judge --store reads: a stored judge, less its comparisons, with its pairs.
  return StoredJudge.omit({ comparisons: true }).extend({ pairs: z.array(JudgedPair) }).parse(run);
}

// Jev's totals over the people the Haiku full funnel's check read, counted as that check's are,
// checked against that check's own totals in the run, so both are over the same people.
async function scoreTestSet(): Promise<JevOnRun> {
  if (runId === null) throw new Error("The test set needs a run");
  const searches = await testSearches();
  const jevSearches = [];
  const haikuSearches = [];
  const wrongBySearch: Record<string, number> = {};
  for (const search of searches) {
    const questions = FROZEN.test.searches[search.id];
    if (!questions) throw new Error(`Search ${search.id} has no frozen questions`);
    const states = await readStates(pipeline, search.checked.map((person) => person.personId));
    const checked = [];
    for (const person of search.checked) {
      const one = { id: `${search.id}-${person.personId}`, searchId: search.id, sentence: search.sentence, personId: person.personId, criteria: search.criteria, questions };
      const state = stateOf(states, person.personId);
      const { answers } = await savedJevAnswers("test", one, state);
      checked.push({ personId: person.personId, passesMustHaves: answers !== null && accepts(search.criteria, state.items, answers) });
    }
    const key = await answerKey(owner, search.id, null);
    jevSearches.push({ checked, answerKey: key });
    haikuSearches.push({ checked: search.checked, answerKey: key });
    const wrong = tallyAccepted([{ checked, answerKey: key }]).acceptedWrongly;
    if (wrong > 0) wrongBySearch[search.id] = wrong;
  }
  const stored = (await readRun(owner, runId))?.settings.accepted?.totals.full_funnel_haiku;
  const haiku = tallyAccepted(haikuSearches);
  if (stored && !isDeepStrictEqual(stored, haiku)) {
    throw new Error(`The Haiku check's totals here, ${JSON.stringify(haiku)}, are not those saved in run ${runId}, ${JSON.stringify(stored)}`);
  }
  return { pipeline: "full_funnel_haiku", totals: tallyAccepted(jevSearches), wrongBySearch };
}

function printTest(jev: JevOnRun) {
  const { totals } = jev;
  console.log(
    `Test searches of run ${runId}, the Haiku check's people: Jev accepted ${totals.accepted}, ${totals.acceptedWrongly} wrongly; ` +
      `turned down ${totals.rightTurnedDown} of ${totals.rightRead} right people; ${totals.searchesNoneWrong} of ${totals.searches} searches with nobody wrong. ` +
      `Wrong by search: ${JSON.stringify(jev.wrongBySearch)}`,
  );
}

function haikuQuestions(person: PersonState, questions: QuestionSet) {
  return Object.fromEntries(
    Object.entries(requestQuestions(questions, person.items.length))
      .filter(([key]) => !key.startsWith("b_"))
      .map(([key, asked]) => [key, { question: asked.instructions, ...(asked.criteria ? { yes_means: asked.criteria.true, no_means: asked.criteria.false } : {}) }]),
  );
}

function haikuRequest(person: PersonState, questions: ReturnType<typeof haikuQuestions>) {
  return {
    model: HAIKU.model,
    max_tokens: HAIKU.maxTokens,
    thinking: { type: HAIKU.thinking },
    output_config: { effort: HAIKU.effort, format: { type: "json_schema", schema: HAIKU_SCHEMA } },
    system: [{ type: "text", text: HAIKU_SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: `Record:\n${JSON.stringify(person.state, null, 1)}\n\nQuestions:\n${JSON.stringify(questions, null, 1)}` }],
  };
}

// One live Messages call, held in the spend ledger at its most before it starts: the request's
// bytes bound its input tokens, priced as cache writes, the dearest input. A request that got no
// answer counts at its most; an error answer would come again for every call, so it is thrown.
async function askClaude(
  apiKey: string,
  job: Job,
  request: { model: "claude-haiku-5-5" | "claude-sonnet-5-5"; max_tokens: number },
): Promise<{ text: string | null; problem: string | null; costUsd: number; latencyMs: number; raw: unknown }> {
  const body = JSON.stringify(request);
  const maxCostUsd = anthropicCostUsd(
    request.model,
    { input_tokens: 0, cache_creation_input_tokens: Buffer.byteLength(body, "utf8") + SCHEMA_PROMPT_ALLOWANCE, output_tokens: request.max_tokens },
    "standard",
  );
  return paidCall(owner, job, { provider: "anthropic", model: request.model, maxCostUsd }, async () => {
    const started = performance.now();
    try {
      const response = await sendWithRetry(fetch, "https://api.anthropic.com/v1/messages", { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION }, body, {
        retries: 6,
        retryOn: (status) => status === 429 || status >= 500,
        timeoutMs: 600_000,
      });
      const latencyMs = performance.now() - started - response.rateLimitedMs;
      if (response.status !== 200) throw new Error(`The Anthropic API answered HTTP ${response.status}: ${response.text.slice(0, 300)}`);
      const raw = safeJson(response.text);
      const message = MessageReply.safeParse(raw);
      if (!message.success) throw new Error("The Anthropic API's response is not a message");
      const text = message.data.content.find((block) => block.type === "text")?.text ?? null;
      const ended = message.data.stop_reason === "end_turn" && text !== null;
      const costUsd = anthropicCostUsd(request.model, message.data.usage, "standard");
      return { value: { text: ended ? text : null, problem: ended ? null : `stopped with ${message.data.stop_reason}`, costUsd, latencyMs, raw }, costUsd };
    } catch (error) {
      if (!(error instanceof LostRequestError)) throw error;
      return { value: { text: null, problem: error.message, costUsd: maxCostUsd, latencyMs: performance.now() - started, raw: null }, costUsd: maxCostUsd };
    }
  });
}

function providerKey(): string {
  const key = readProviderEnv("anthropic", process.env);
  if (!key.ok) quit(key.problem);
  return key.value;
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function quit(problem: string): never {
  console.error(`${problem}\n\n${USAGE}`);
  process.exit(1);
}
