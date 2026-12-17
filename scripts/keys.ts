import nextEnv from "@next/env";
import { sql } from "kysely";
import { parseArgs } from "node:util";
import { createAccessKey, DEFAULT_DAILY_SEARCHES, revokeAccessKey } from "../src/lib/access-keys";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl } from "../src/lib/env";
import { formatLatency, formatUsd } from "../src/lib/format";

nextEnv.loadEnvConfig(process.cwd(), true);

const usage =
  "Usage: pnpm keys create <label> [--daily N] [--site URL]  makes a key allowed N searches a UTC day\n" +
  `                                                   (default ${DEFAULT_DAILY_SEARCHES}) and prints its access link, once\n` +
  "       pnpm keys list                             every key: when its link was opened, today's searches (UTC) and the last one\n" +
  "       pnpm keys revoke <label>                   turns a key off for good\n" +
  "       pnpm keys log [--label L] [--limit N]      the latest searches, newest first (default 50)";
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    site: { type: "string", default: "https://bench.abdulsami.dev" },
    daily: { type: "string", default: String(DEFAULT_DAILY_SEARCHES) },
    label: { type: "string" },
    limit: { type: "string", default: "50" },
  },
});
const [command, label] = positionals;
const limit = Number(values.limit);
const daily = Number(values.daily);
const valid =
  (command === "create" && label !== undefined && positionals.length === 2 && Number.isInteger(daily) && daily > 0) ||
  (command === "revoke" && label !== undefined && positionals.length === 2) ||
  ((command === "list" || command === "log") && positionals.length === 1 && Number.isInteger(limit) && limit > 0);
if (!valid) {
  console.error(usage);
  process.exit(1);
}

const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
if (!ownerUrl.ok) {
  console.error(ownerUrl.problem);
  process.exit(1);
}

const owner = connectDatabase(ownerUrl.value);
try {
  if (command === "create" && label !== undefined) {
    const key = await createAccessKey(owner, label, daily);
    const link = new URL("/access", values.site);
    link.searchParams.set("key", key);
    console.log(`Made a key labelled ${JSON.stringify(label)}, allowed ${daily} searches a UTC day. Its access link, shown only this once:\n${link}`);
  } else if (command === "revoke" && label !== undefined) {
    if (!(await revokeAccessKey(owner, label))) {
      console.error(`No key is labelled ${JSON.stringify(label)}.`);
      process.exitCode = 1;
    } else {
      console.log(`Revoked the key labelled ${JSON.stringify(label)}. Its link no longer works.`);
    }
  } else if (command === "list") {
    const keys = await owner
      .selectFrom("live.access_key as key")
      .leftJoin("live.search as search", "search.key_id", "key.id")
      .select([
        "key.label",
        "key.active",
        "key.daily_limit",
        "key.created_at",
        "key.first_opened_at",
        "key.last_opened_at",
        sql<number>`(count(search.id) filter (
          where search.started_at >= (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC') and search.counted
        ))::integer`.as("today"),
        sql<number>`(
          select coalesce(sum(refusal.count), 0) from live.refusal as refusal
          where refusal.key_id = key.id and refusal.day = (now() at time zone 'UTC')::date
        )::integer`.as("refused_today"),
        sql<Date | null>`max(search.started_at)`.as("last_search"),
      ])
      .groupBy("key.id")
      .orderBy("key.id")
      .execute();
    if (keys.length === 0) console.log("No keys yet. Make one with: pnpm keys create <label>");
    for (const key of keys) {
      const opened = key.first_opened_at === null ? "never opened" : `opened first ${key.first_opened_at.toISOString()}, last ${key.last_opened_at?.toISOString()}`;
      console.log(
        `${key.label}: ${key.active ? "active" : "revoked"}, ${key.today} of ${key.daily_limit} searches today (UTC), refused ${key.refused_today} times today, ` +
          `made ${key.created_at.toISOString()}, ${opened}, last search ${key.last_search?.toISOString() ?? "never"}`,
      );
    }
    if (keys.length > 0) {
      console.log("An email scanner or a link preview can open a link before its recipient does, so an opening alone does not show who opened it.");
    }
  } else {
    let query = owner
      .selectFrom("live.search as search")
      .innerJoin("live.access_key as key", "key.id", "search.key_id")
      .select(["key.label", "search.query", "search.started_at", "search.outcome", "search.latency_ms", "search.waited_ms", "search.cost_usd", "search.continues"])
      .orderBy("search.id", "desc")
      .limit(limit);
    if (values.label !== undefined) query = query.where("key.label", "=", values.label);
    const searches = await query.execute();
    if (searches.length === 0) console.log("No searches logged.");
    // The query is printed as JSON, so whatever a visitor typed prints as one plain line. Latency
    // is the benchmark's measure, shown on the page; waited is the visitor's time until the end. A
    // page of more people of a search (Show more) is marked as one.
    for (const search of searches) {
      console.log(
        `${search.started_at.toISOString()}  ${search.label}  ${search.outcome ?? "running, or did not finish"}  ` +
          `latency ${search.latency_ms === null ? "-" : formatLatency(search.latency_ms)}  waited ${search.waited_ms === null ? "-" : formatLatency(search.waited_ms)}  ` +
          `${search.cost_usd === null ? "-" : formatUsd(search.cost_usd)}  ${search.continues === null ? "" : "show more of "}${JSON.stringify(search.query)}`,
      );
    }
  }
} finally {
  await owner.destroy();
}
