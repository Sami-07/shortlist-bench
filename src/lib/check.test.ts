import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Kysely, PGliteDialect, sql } from "kysely";
import { Migrator } from "kysely/migration";
import { describe, expect, it } from "vitest";
import { runCheck } from "./check";
import { migrations, type Database } from "./db";
import { openTestDatabase } from "../test-helpers/test-database";

const KEYS = {
  ANTHROPIC_API_KEY: "sk-ant-test-0123456789",
  DEEPSEEK_API_KEY: "sk-deepseek-test-0123456789",
  VOYAGE_API_KEY: "pa-voyage-test-0123456789",
  DATABASE_URL: "postgresql://neondb_owner:db-pass%40word-0123@ep-quiet-bird-a1b2c3d4.eu-central-1.aws.neon.tech/neondb?sslmode=require",
};
const DATABASE_PASSWORD = { raw: "db-pass%40word-0123", decoded: "db-pass@word-0123" };
const PIPELINE_DATABASE_URL = "postgresql://bench_pipeline:pipeline-pass-0123@ep-quiet-bird-a1b2c3d4.eu-central-1.aws.neon.tech/neondb";

const HIVE_CHAT = "POST https://api-cdn.thehive.ai/api/v3/chat/completions";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Response bodies follow the shapes in each provider's API reference (see docs/providers.md).
const PROVIDER_RESPONSES: Record<string, () => Response> = {
  "GET https://api.anthropic.com/v1/models/claude-haiku-5-5": () =>
    json({ type: "model", id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", lifecycle: "active" }),
  "GET https://api.anthropic.com/v1/models/claude-sonnet-5-5": () =>
    json({ type: "model", id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", lifecycle: "active" }),
  "POST https://api.anthropic.com/v1/messages": () =>
    json({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [{ type: "text", text: "OK" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 12, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    }),
  // Hive documents no non-streaming body; the usage object is the one a live call returned.
  [HIVE_CHAT]: () =>
    json({
      id: "chat_1",
      object: "chat.completion",
      model: "deepseek-ai/deepseek-v4.1-flash-1214",
      choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 42,
        completion_tokens: 6,
        total_tokens: 48,
        prompt_tokens_details: { cached_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: 0 },
      },
    }),
  "POST https://api.voyageai.com/v1/embeddings": () =>
    json({
      object: "list",
      data: [{ object: "embedding", embedding: Array.from({ length: 512 }, () => 0.01), index: 0 }],
      model: "voyage-4",
      usage: { total_tokens: 4 },
    }),
  "POST https://api.voyageai.com/v1/rerank": () =>
    json({ object: "list", data: [{ index: 0, relevance_score: 0.9 }], model: "rerank-3", usage: { total_tokens: 6 } }),
};

function fakeFetch(overrides: Record<string, () => Response | Promise<Response>> = {}): typeof fetch {
  return async (input, init) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const respond = overrides[key] ?? PROVIDER_RESPONSES[key];
    if (!respond) throw new Error(`unexpected request ${key}`);
    return respond();
  };
}

async function check(env: Record<string, string>, fetch: typeof globalThis.fetch, db?: Kysely<Database>) {
  const database = db ?? (await openTestDatabase());
  return runCheck({ env, fetch, connect: () => database });
}

function line(report: { lines: string[] }, provider: string) {
  return report.lines.find((l) => l.startsWith(provider)) ?? "";
}

describe("runCheck", () => {
  it("reports every provider as working and records the test calls in the spend ledger", async () => {
    const database = await openTestDatabase();
    await database.insertInto("visible.person").values({ id: 1, name: "Mei Tanaka", headline: "VP Engineering at Kestrel Labs", location: "New York" }).execute();
    await database.insertInto("visible.chunk").values({ person_id: 1, kind: "profile", body: "Mei Tanaka · VP Engineering · profile\nVP Engineering at Kestrel Labs" }).execute();

    const report = await check({ ...KEYS, PIPELINE_DATABASE_URL }, fakeFetch(), database);

    expect(report.ok).toBe(true);
    expect(line(report, "Neon")).toMatch(/^Neon\s+working\s+.*pgvector .* available.*spend ledger ready/);
    expect(line(report, "Keyword")).toMatch(/^Keyword\s+working\s+BM25 search as bench_pipeline found 1 people$/);
    expect(line(report, "Voyage")).toMatch(/^Voyage\s+working\s+voyage-4 returned 512 dimensions; rerank-3 ok/);
    expect(line(report, "Hive")).toMatch(/^Hive\s+working\s+deepseek-ai\/deepseek-v4\.1-flash-1214 test call ok, cost \$0\.000006$/);
    expect(line(report, "Anthropic")).toMatch(
      /^Anthropic\s+working\s+claude-haiku-5-5 and claude-sonnet-5-5 active; test call ok, cost \$0\.000003/,
    );
    expect(line(report, "Spend so far")).toMatch(/anthropic \$0\.000003 of \$15\.00, deepseek \$0\.000006 of \$30\.00/);
  });

  it("names a missing variable for its provider and still checks the others", async () => {
    const env = { DATABASE_URL: KEYS.DATABASE_URL, VOYAGE_API_KEY: KEYS.VOYAGE_API_KEY };

    const report = await check(env, fakeFetch());

    expect(report.ok).toBe(false);
    expect(line(report, "Hive")).toMatch(/^Hive\s+FAILING\s+DEEPSEEK_API_KEY is not set$/);
    expect(line(report, "Anthropic")).toMatch(/^Anthropic\s+FAILING\s+ANTHROPIC_API_KEY is not set$/);
    expect(line(report, "Voyage")).toMatch(/^Voyage\s+working/);
    expect(line(report, "Neon")).toMatch(/^Neon\s+working/);
    expect(report.lines).toContain("Copy .env.example to .env.local and fill in the missing values.");
  });

  it("keeps checking the others when one provider cannot be reached", async () => {
    const unreachable = () => Promise.reject(new TypeError("fetch failed"));
    const fetch = fakeFetch({ [HIVE_CHAT]: unreachable });

    const report = await check(KEYS, fetch);

    expect(line(report, "Hive")).toMatch(/^Hive\s+FAILING\s+fetch failed/);
    expect(line(report, "Anthropic")).toMatch(/^Anthropic\s+working/);
    expect(line(report, "Voyage")).toMatch(/^Voyage\s+working/);
  });

  it("never prints a key or the database password, even when an error echoes it back", async () => {
    const fetch = fakeFetch({
      "GET https://api.anthropic.com/v1/models/claude-haiku-5-5": () =>
        json(
          { type: "error", error: { type: "invalid_request_error", message: `invalid x-api-key ${KEYS.ANTHROPIC_API_KEY}` } },
          400,
        ),
    });
    const echoingDatabase = new Kysely<Database>({
      dialect: new PGliteDialect({
        pglite: () =>
          Promise.reject(
            new Error(
              `cannot connect to ${KEYS.DATABASE_URL} with password ${DATABASE_PASSWORD.raw}, ` +
                `decoded ${DATABASE_PASSWORD.decoded}`,
            ),
          ),
      }),
    });

    const report = await check(KEYS, fetch, echoingDatabase);
    const output = report.lines.join("\n");

    expect(line(report, "Anthropic")).toMatch(/^Anthropic\s+FAILING\s+claude-haiku-5-5: HTTP 400: invalid x-api-key \[redacted\]/);
    expect(line(report, "Neon")).toMatch(
      /^Neon\s+FAILING\s+cannot connect to \[redacted\] with password \[redacted\], decoded \[redacted\]$/,
    );
    for (const secret of [...Object.values(KEYS), DATABASE_PASSWORD.raw, DATABASE_PASSWORD.decoded]) {
      expect(output).not.toContain(secret);
    }
  });

  it("reports a rejected key in its own words, never the provider's, which can show part of the key", async () => {
    const fetch = fakeFetch({
      [HIVE_CHAT]: () => json({ status_code: 401, message: "Invalid API key ****6789" }, 401),
      "POST https://api.voyageai.com/v1/embeddings": () => json({ detail: "Key pa-v****6789 is not allowed" }, 403),
    });

    const report = await check(KEYS, fetch);

    expect(line(report, "Hive")).toMatch(/^Hive\s+FAILING\s+HTTP 401: the key was rejected; check DEEPSEEK_API_KEY$/);
    expect(line(report, "Voyage")).toMatch(/^Voyage\s+FAILING\s+HTTP 403: the key was rejected; check VOYAGE_API_KEY$/);
    expect(report.lines.join("\n")).not.toContain("6789");
  });

  it("tells the owner to add credit when Hive answers 405", async () => {
    const fetch = fakeFetch({
      [HIVE_CHAT]: () =>
        json({ status_code: 405, message: "Your Organization is currently paused. Please check your account balance" }, 405),
    });

    const report = await check(KEYS, fetch);

    expect(line(report, "Hive")).toMatch(
      /^Hive\s+FAILING\s+HTTP 405: the Hive account is out of credit; add Organization Credit, then run pnpm check again$/,
    );
  });

  it("does not mangle the report when a database password is very short", async () => {
    const env = { DATABASE_URL: "postgresql://postgres:x@127.0.0.1:5432/postgres" };

    const report = await check(env, fakeFetch());

    expect(report.lines).toContain("Copy .env.example to .env.local and fill in the missing values.");
  });

  it("keeps the report when the database password has a % that is not a percent escape", async () => {
    const env = { ...KEYS, DATABASE_URL: "postgresql://postgres:db-pass%word-0123@127.0.0.1:5432/postgres" };

    const report = await check(env, fakeFetch());

    expect(line(report, "Neon")).toMatch(/^Neon\s+working/);
    expect(line(report, "Anthropic")).toMatch(/^Anthropic\s+working/);
  });

  it("reports a missing model by name", async () => {
    const fetch = fakeFetch({
      "GET https://api.anthropic.com/v1/models/claude-sonnet-5-5": () =>
        json({ type: "error", error: { type: "not_found_error", message: "model: claude-sonnet-5-5" } }, 404),
    });

    const report = await check(KEYS, fetch);

    expect(line(report, "Anthropic")).toMatch(/^Anthropic\s+FAILING\s+claude-sonnet-5-5: HTTP 404: model: claude-sonnet-5-5/);
  });

  it("skips paid test calls when the database is down, but still checks keys for free where it can", async () => {
    const down = new Kysely<Database>({
      dialect: new PGliteDialect({ pglite: () => Promise.reject(new Error("connect ECONNREFUSED")) }),
    });
    const fetch = fakeFetch({ [HIVE_CHAT]: () => Promise.reject(new Error("paid call made without the ledger")) });

    const report = await check(KEYS, fetch, down);

    expect(line(report, "Neon")).toMatch(/^Neon\s+FAILING\s+connect ECONNREFUSED/);
    expect(line(report, "Anthropic")).toMatch(
      /^Anthropic\s+FAILING\s+claude-haiku-5-5 and claude-sonnet-5-5 active; test call skipped: the spend ledger is unavailable/,
    );
    expect(line(report, "Hive")).toMatch(
      /^Hive\s+FAILING\s+key not checked: Hive has no free endpoint, and its paid test call needs the spend ledger, which is unavailable$/,
    );
    expect(line(report, "Voyage")).toMatch(/^Voyage\s+working\s+.*not recorded: the spend ledger is unavailable/);
  });

  it("keeps the report when the spend totals cannot be read at the end", async () => {
    const database = await openTestDatabase();
    const fetch = fakeFetch({
      "POST https://api.voyageai.com/v1/rerank": async () => {
        await sql`drop table spend`.execute(database);
        return PROVIDER_RESPONSES["POST https://api.voyageai.com/v1/rerank"]?.() ?? json({}, 500);
      },
    });

    const report = await check({ DATABASE_URL: KEYS.DATABASE_URL, VOYAGE_API_KEY: KEYS.VOYAGE_API_KEY }, fetch, database);

    expect(line(report, "Neon")).toMatch(/^Neon\s+working/);
    expect(line(report, "Spend so far")).toMatch(/^Spend so far: unavailable \(.*relation "spend" does not exist/);
  });

  it("fails the keyword search without the BM25 migration, without anyone to find, or without the pipeline's login", async () => {
    const unmigrated = new Kysely<Database>({ dialect: new PGliteDialect({ pglite: await PGlite.create({ extensions: { vector } }) }) });
    const before = Object.fromEntries(Object.entries(migrations).filter(([name]) => name < "0017"));
    const { error } = await new Migrator({ db: unmigrated, provider: { getMigrations: async () => before } }).migrateToLatest();
    if (error) throw new Error("Migrating to 0016 failed", { cause: error });
    const env = { ...KEYS, PIPELINE_DATABASE_URL };

    const withoutBm25 = await check(env, fakeFetch(), unmigrated);
    const withoutPeople = await check(env, fakeFetch());
    const withoutLogin = await check(KEYS, fakeFetch());

    expect(line(withoutBm25, "Keyword")).toMatch(/^Keyword\s+FAILING\s+visible\.bm25_score is missing: run pnpm db:migrate$/);
    expect(line(withoutPeople, "Keyword")).toMatch(/^Keyword\s+FAILING\s+a search for VP Engineering as bench_pipeline found nobody: run pnpm generate$/);
    expect(line(withoutLogin, "Keyword")).toMatch(/^Keyword\s+FAILING\s+PIPELINE_DATABASE_URL is not set; pnpm db:logins writes it$/);
    expect([withoutBm25.ok, withoutPeople.ok, withoutLogin.ok]).toEqual([false, false, false]);
  });

  it("tells the owner to migrate when the spend ledger table is missing", async () => {
    const empty = new Kysely<Database>({
      dialect: new PGliteDialect({ pglite: await PGlite.create({ extensions: { vector } }) }),
    });

    const report = await check(KEYS, fakeFetch(), empty);

    expect(line(report, "Neon")).toMatch(/^Neon\s+FAILING\s+.*spend ledger missing: run pnpm db:migrate/);
  });
});
