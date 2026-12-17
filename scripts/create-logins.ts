import nextEnv from "@next/env";
import { sql } from "kysely";
import { randomBytes } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl, type DatabaseUrlVariable } from "../src/lib/env";

// Gives the bench_pipeline, bench_site and bench_live roles (created by pnpm db:migrate) a login
// with a new random password, and writes each connection string to .env.local. Nothing secret is
// printed. A login whose variable is already set is left alone and only checked: it must be
// refused hidden facts and live search's access keys.

const envPath = join(process.cwd(), ".env.local");
nextEnv.loadEnvConfig(process.cwd(), true);

const ownerUrl = readDatabaseUrl("DATABASE_URL", process.env);
if (!ownerUrl.ok) {
  console.error(ownerUrl.problem);
  process.exit(1);
}

const logins: { role: string; variable: DatabaseUrlVariable }[] = [
  { role: "bench_pipeline", variable: "PIPELINE_DATABASE_URL" },
  { role: "bench_site", variable: "SITE_DATABASE_URL" },
  { role: "bench_live", variable: "LIVE_DATABASE_URL" },
];

const owner = connectDatabase(ownerUrl.value);
try {
  for (const { role, variable } of logins) {
    if (process.env[variable]) {
      console.log(`${variable} is already set, so ${role} keeps its password.`);
    } else {
      const password = randomBytes(24).toString("base64url");
      // Neon refuses a SCRAM verifier here ("Neon only supports being given plaintext passwords"),
      // so the password itself is sent and Neon stores its hash. It travels over TLS, but may appear
      // in Neon's own statement logs.
      await sql`alter role ${sql.id(role)} with login password ${sql.lit(password)}`.execute(owner);
      const url = new URL(ownerUrl.value);
      url.username = role;
      url.password = password;
      const existing = await readFile(envPath, "utf8").catch((error: unknown) => {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
        throw error;
      });
      await appendFile(envPath, `${existing === "" || existing.endsWith("\n") ? "" : "\n"}${variable}=${url}\n`);
      process.env[variable] = url.toString();
      console.log(`Gave ${role} a login and wrote ${variable} to .env.local.`);
    }

    const url = readDatabaseUrl(variable, process.env);
    if (!url.ok) throw new Error(url.problem);
    const login = connectDatabase(url.value);
    try {
      const { rows } = await sql<{ user: string }>`select current_user as user`.execute(login);
      for (const { table, what } of [
        { table: "hidden.seat", what: "hidden facts" },
        { table: "live.access_key", what: "access keys" },
      ]) {
        const refused = await sql`select 1 from ${sql.table(table)} limit 1`.execute(login).then(
          () => false,
          (error: unknown) => {
            if (error instanceof Error && "code" in error && error.code === "42501") return true;
            throw error;
          },
        );
        console.log(`${variable} logs in as ${rows[0]?.user} and ${refused ? "is refused" : "can read"} ${what}.`);
        if (!refused) process.exitCode = 1;
      }
    } finally {
      await login.destroy();
    }
  }
} finally {
  await owner.destroy();
}
