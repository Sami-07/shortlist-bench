import { sql, type Kysely } from "kysely";
import { z } from "zod";
import type { Database } from "./db";
import { PROVIDER_VARIABLE, readDatabaseUrl, readProviderEnv, type Provider } from "./env";
import { ANTHROPIC_VERSION } from "./http";
import { anthropicCostUsd, deepseekCostUsd, voyageCostUsd } from "./prices";
import { PROVIDER_CAP_USD, paidCall, spentUsd, usd, type Job, type PaidCallSpec } from "./spend";

export type CheckDeps = {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  connect: (databaseUrl: string) => Kysely<Database>;
};

type Outcome = { ok: boolean; detail: string };

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-5";
const FLASH = "deepseek-ai/deepseek-v4.1-flash-1214";
const NEON_FREE_STORAGE_MB = 1024;
const REQUEST_TIMEOUT_MS = 20_000;
// The test prompts are a few tokens long; these bounds cap what one test call can be billed.
const TEST_PROMPT_MAX_TOKENS = 200;
const TEST_REPLY_MAX_TOKENS = 16;

// Checks each provider independently: one failing never stops the others being checked.
// Paid test calls go through the spend ledger, so they count toward the budgets.
export async function runCheck({ env, fetch, connect }: CheckDeps): Promise<{ ok: boolean; lines: string[] }> {
  const lines: string[] = [];
  const job: Job = { name: "check", budgetUsd: 0.01, log: (line) => lines.push(line) };
  const outcomes: Outcome[] = [];
  const report = (label: string, outcome: Outcome) => {
    outcomes.push(outcome);
    lines.push(`${label.padEnd(10)}${outcome.ok ? "working" : "FAILING"}  ${outcome.detail}`);
  };

  const databaseEnv = readProviderEnv("neon", env);
  const db = databaseEnv.ok ? connect(databaseEnv.value) : null;
  const pipelineUrl = readDatabaseUrl("PIPELINE_DATABASE_URL", env);
  const pipeline = pipelineUrl.ok ? connect(pipelineUrl.value) : null;
  try {
    let ledger: Kysely<Database> | null = null;
    if (!databaseEnv.ok) {
      report("Neon", { ok: false, detail: databaseEnv.problem });
    } else if (db) {
      const neon = await attempt(() => checkNeon(db));
      if (neon.ok) ledger = db;
      report("Neon", neon);
    }
    if (!pipelineUrl.ok) {
      report("Keyword", { ok: false, detail: `${pipelineUrl.problem}; pnpm db:logins writes it` });
    } else if (pipeline) {
      report("Keyword", await attempt(() => checkKeyword(pipeline)));
    }

    const probes: [Provider, string, (http: Http, key: string) => Promise<Outcome>][] = [
      ["voyage", "Voyage", (http, key) => checkVoyage(http, key, ledger, job)],
      ["deepseek", "Hive", (http, key) => checkHive(http, key, ledger, job)],
      ["anthropic", "Anthropic", (http, key) => checkAnthropic(http, key, ledger, job)],
    ];
    for (const [provider, label, probe] of probes) {
      const providerEnv = readProviderEnv(provider, env);
      const http: Http = (url, init) => request(fetch, PROVIDER_VARIABLE[provider], url, init);
      report(label, providerEnv.ok ? await attempt(() => probe(http, providerEnv.value)) : { ok: false, detail: providerEnv.problem });
    }

    if (ledger) {
      try {
        const totals = await Promise.all(
          (["anthropic", "deepseek", "voyage"] as const).map(async (provider) => {
            const cap = PROVIDER_CAP_USD[provider];
            const spent = usd(await spentUsd(ledger, provider));
            return cap === undefined ? `${provider} ${spent}` : `${provider} ${spent} of $${cap.toFixed(2)}`;
          }),
        );
        lines.push(`Spend so far: ${totals.join(", ")}`);
      } catch (error) {
        lines.push(`Spend so far: unavailable (${describe(error)})`);
      }
    }
    if (outcomes.some((o) => o.detail.endsWith(" is not set"))) {
      lines.push("Copy .env.example to .env.local and fill in the missing values.");
    }
  } finally {
    await db?.destroy();
    await pipeline?.destroy();
  }

  return { ok: outcomes.every((o) => o.ok), lines: lines.map((line) => redact(line, env)) };
}

async function checkNeon(db: Kysely<Database>): Promise<Outcome> {
  const { rows } = await sql<{ version: string; pgvector: string | null; mb: number; ledger_ready: boolean }>`
    select version() as version,
      (select default_version from pg_available_extensions where name = 'vector') as pgvector,
      pg_database_size(current_database())::float8 / 1048576 as mb,
      to_regclass('public.spend') is not null as ledger_ready
  `.execute(db);
  const row = rows[0];
  if (!row) throw new Error("the database returned no row");
  const version = row.version.split(" on ")[0] ?? row.version;
  const size = `database ${row.mb.toFixed(1)} MB of ${NEON_FREE_STORAGE_MB} MB free-plan limit`;
  if (row.pgvector === null) return { ok: false, detail: `${version}; pgvector is not available` };
  const summary = `${version}, pgvector ${row.pgvector} available, ${size}`;
  if (!row.ledger_ready) return { ok: false, detail: `${summary}; spend ledger missing: run pnpm db:migrate` };
  return { ok: true, detail: `${summary}, spend ledger ready` };
}

// A keyword search through the pipeline's own login. A database without lakebase_text cannot be
// migrated, but the tests' stand-in for BM25 searches without it, so this asks for the extension too.
async function checkKeyword(pipeline: Kysely<Database>): Promise<Outcome> {
  const { rows } = await sql<{ bm25: string | null; people: number }>`
    select (select extversion from pg_extension where extname = 'lakebase_text') as bm25,
      (select count(*)::int from visible.keyword_people('VP Engineering', null, 10)) as people
  `.execute(pipeline);
  const row = rows[0];
  if (!row) throw new Error("the database returned no row");
  if (row.bm25 === null) return { ok: false, detail: "lakebase_text is not installed, so there is no BM25: run pnpm db:migrate" };
  return { ok: true, detail: `BM25 from lakebase_text ${row.bm25}; a search as bench_pipeline found ${row.people} people` };
}

type Http = (url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: unknown }) => Promise<unknown>;

const VoyageEmbeddings = z.object({
  data: z.array(z.object({ embedding: z.array(z.number()) })),
  usage: z.object({ total_tokens: z.number() }),
});
const VoyageRerank = z.object({
  data: z.array(z.object({ index: z.number(), relevance_score: z.number() })),
  usage: z.object({ total_tokens: z.number() }),
});

async function checkVoyage(http: Http, key: string, ledger: Kysely<Database> | null, job: Job): Promise<Outcome> {
  const headers = { authorization: `Bearer ${key}` };
  // Voyage calls cost nothing inside the free token allowance, so they still run when the
  // ledger is down; they are recorded whenever it is up.
  const record = <T>(spec: PaidCallSpec, run: () => Promise<{ value: T; costUsd: number }>) =>
    ledger ? paidCall(ledger, job, spec, run) : run().then((result) => result.value);

  const dimensions = await record(
    { provider: "voyage", model: "voyage-4", maxCostUsd: voyageCostUsd("voyage-4", TEST_PROMPT_MAX_TOKENS) },
    async () => {
      const body = parse(
        VoyageEmbeddings,
        await http("https://api.voyageai.com/v1/embeddings", {
          method: "POST",
          headers,
          body: { input: ["Shortlist Bench provider check"], model: "voyage-4", input_type: "document", output_dimension: 512 },
        }),
        "voyage-4",
      );
      return { value: body.data[0]?.embedding.length ?? 0, costUsd: voyageCostUsd("voyage-4", body.usage.total_tokens) };
    },
  );
  if (dimensions !== 512) return { ok: false, detail: `voyage-4 returned ${dimensions} dimensions, expected 512` };

  await record({ provider: "voyage", model: "rerank-3", maxCostUsd: voyageCostUsd("rerank-3", TEST_PROMPT_MAX_TOKENS) }, async () => {
    const body = parse(
      VoyageRerank,
      await http("https://api.voyageai.com/v1/rerank", {
        method: "POST",
        headers,
        body: { query: "provider check", documents: ["Shortlist Bench provider check"], model: "rerank-3" },
      }),
      "rerank-3",
    );
    return { value: body.data.length, costUsd: voyageCostUsd("rerank-3", body.usage.total_tokens) };
  });
  const unrecorded = ledger ? "" : "; not recorded: the spend ledger is unavailable";
  return { ok: true, detail: `voyage-4 returned 512 dimensions; rerank-3 ok${unrecorded}` };
}

const HiveChat = z.object({
  usage: z.object({
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
    prompt_tokens_details: z.object({ cached_tokens: z.number() }).nullish(),
  }),
});

// Hive has no documented endpoint that lists models or reads the balance, so the only way to
// check the key is a paid call, and a paid call is never made without the ledger to record it.
async function checkHive(http: Http, key: string, ledger: Kysely<Database> | null, job: Job): Promise<Outcome> {
  if (!ledger) {
    return {
      ok: false,
      detail: "key not checked: Hive has no free endpoint, and its paid test call needs the spend ledger, which is unavailable",
    };
  }
  // Every prompt token is priced at the full input rate, so the bound holds whatever is cached.
  const maxCostUsd = deepseekCostUsd({ prompt_tokens: TEST_PROMPT_MAX_TOKENS, completion_tokens: TEST_REPLY_MAX_TOKENS });
  const cost = await paidCall(ledger, job, { provider: "deepseek", model: FLASH, maxCostUsd }, async () => {
    const response = await http("https://api-cdn.thehive.ai/api/v3/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: {
        model: FLASH,
        messages: [{ role: "user", content: "Reply with OK." }],
        max_completion_tokens: TEST_REPLY_MAX_TOKENS,
        reasoning_effort: "none",
      },
    }).catch((error: unknown) => {
      // Hive answers 405 when the organisation's credit has run out.
      if (error instanceof HttpError && error.status === 405) {
        throw new Error("HTTP 405: the Hive account is out of credit; add Organization Credit, then run pnpm check again");
      }
      throw error;
    });
    const body = parse(HiveChat, response, FLASH);
    const costUsd = deepseekCostUsd(body.usage);
    return { value: costUsd, costUsd };
  });
  return { ok: true, detail: `${FLASH} test call ok, cost ${usd(cost)}` };
}

const AnthropicModel = z.object({ id: z.string(), lifecycle: z.string() });
const AnthropicMessage = z.object({
  usage: z.object({
    input_tokens: z.number(),
    output_tokens: z.number(),
    cache_creation_input_tokens: z.number().nullish(),
    cache_read_input_tokens: z.number().nullish(),
  }),
});

async function checkAnthropic(http: Http, key: string, ledger: Kysely<Database> | null, job: Job): Promise<Outcome> {
  const headers = { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION };
  for (const model of [HAIKU, SONNET]) {
    const info = await http(`https://api.anthropic.com/v1/models/${model}`, { method: "GET", headers }).then(
      (body) => parse(AnthropicModel, body, model),
      (error: unknown) => {
        throw new Error(model, { cause: error });
      },
    );
    if (info.lifecycle !== "active") return { ok: false, detail: `${model} is ${info.lifecycle}` };
  }
  const summary = `${HAIKU} and ${SONNET} active`;
  if (!ledger) return { ok: false, detail: `${summary}; test call skipped: the spend ledger is unavailable` };

  const maxCostUsd = anthropicCostUsd(
    HAIKU,
    { input_tokens: TEST_PROMPT_MAX_TOKENS, output_tokens: TEST_REPLY_MAX_TOKENS },
    "standard",
  );
  const cost = await paidCall(ledger, job, { provider: "anthropic", model: HAIKU, maxCostUsd }, async () => {
    const body = parse(
      AnthropicMessage,
      await http("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers,
        body: {
          model: HAIKU,
          max_tokens: TEST_REPLY_MAX_TOKENS,
          thinking: { type: "disabled" },
          output_config: { effort: "low" },
          messages: [{ role: "user", content: "Reply with OK." }],
        },
      }),
      HAIKU,
    );
    const costUsd = anthropicCostUsd(HAIKU, body.usage, "standard");
    return { value: costUsd, costUsd };
  });
  return { ok: true, detail: `${summary}; test call ok, cost ${usd(cost)}` };
}

class HttpError extends Error {
  override name = "HttpError";
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const ErrorBody = z.union([z.object({ error: z.object({ message: z.string() }) }), z.object({ detail: z.string() })]);

async function request(
  fetch: typeof globalThis.fetch,
  keyVariable: string,
  url: string,
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: unknown },
): Promise<unknown> {
  const response = await fetch(url, {
    method: init.method,
    headers: init.body === undefined ? init.headers : { ...init.headers, "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  // A provider's own rejection message can quote part of the key (DeepSeek's own API shows its
  // last four characters), which redaction of the whole key cannot catch.
  if (response.status === 401 || response.status === 403) {
    throw new Error(`HTTP ${response.status}: the key was rejected; check ${keyVariable}`);
  }
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(safeJson(text));
    const message = !parsed.success ? text.slice(0, 200) : "error" in parsed.data ? parsed.data.error.message : parsed.data.detail;
    throw new HttpError(response.status, `HTTP ${response.status}: ${message}`);
  }
  return safeJson(text);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function parse<T>(schema: z.ZodType<T>, data: unknown, what: string): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new Error(`unexpected ${what} response: ${z.prettifyError(result.error)}`);
  return result.data;
}

async function attempt(probe: () => Promise<Outcome>): Promise<Outcome> {
  try {
    return await probe();
  } catch (error) {
    return { ok: false, detail: describe(error) };
  }
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message}: ${describe(error.cause)}` : error.message;
}

// Belt and braces: provider error messages are printed, so strip any secret they echo back.
// Strings under 8 characters are skipped: replacing them would garble ordinary words, and no
// real API key is that short.
function redact(line: string, env: Record<string, string | undefined>): string {
  const secrets = [env.ANTHROPIC_API_KEY, env.DEEPSEEK_API_KEY, env.VOYAGE_API_KEY, env.DATABASE_URL, env.PIPELINE_DATABASE_URL];
  for (const databaseUrl of [env.DATABASE_URL, env.PIPELINE_DATABASE_URL]) {
    if (!databaseUrl || !URL.canParse(databaseUrl)) continue;
    const password = new URL(databaseUrl).password;
    secrets.push(password);
    try {
      secrets.push(decodeURIComponent(password));
    } catch {
      // A % that starts no valid escape cannot be decoded, by pg either, so the raw password
      // pushed above is the only form of it that can appear in a message.
    }
  }
  return secrets
    .map((secret) => secret?.trim() ?? "")
    .filter((secret) => secret.length >= 8)
    .reduce((text, secret) => text.split(secret).join("[redacted]"), line);
}
