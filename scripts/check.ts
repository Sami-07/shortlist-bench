import nextEnv from "@next/env";
import { runCheck } from "../src/lib/check";
import { connectDatabase } from "../src/lib/db";

// Reads .env.local (and .env) the same way the Next.js app does.
nextEnv.loadEnvConfig(process.cwd(), true);

const report = await runCheck({ env: process.env, fetch, connect: connectDatabase });
for (const line of report.lines) console.log(line);
process.exitCode = report.ok ? 0 : 1;
