import type { Kysely } from "kysely";
import { createHash, randomBytes } from "node:crypto";
import type { Database } from "./db";

// Access keys as the owner makes and revokes them through the owner login (pnpm keys). The
// website never reads the keys' table; it calls live search's functions (src/lib/live-search.ts).

// A key is 32 random bytes, so it cannot be guessed and needs no slow hash: only its SHA-256 is
// stored, and the key itself is shown once, when it is made.
export const hashKey = (key: string) => createHash("sha256").update(key, "utf8").digest();

// How many searches a new key may run in a UTC day, unless pnpm keys create is given --daily. Ten
// searches cost about $0.30, so one recipient cannot use up the day's budget that every key shares
// (live.limits() in migration 0012_live_search).
export const DEFAULT_DAILY_SEARCHES = 10;

// Makes a key for one recipient, under a label that names them in the log, and returns the key.
export async function createAccessKey(owner: Kysely<Database>, label: string, dailySearches: number): Promise<string> {
  const key = randomBytes(32).toString("base64url");
  await owner.insertInto("live.access_key").values({ label, key_hash: hashKey(key), daily_limit: dailySearches }).execute();
  return key;
}

// Turns a key off for good. Returns false when no key has that label.
export async function revokeAccessKey(owner: Kysely<Database>, label: string): Promise<boolean> {
  const result = await owner.updateTable("live.access_key").set({ active: false }).where("label", "=", label).executeTakeFirst();
  return result.numUpdatedRows > BigInt(0);
}
