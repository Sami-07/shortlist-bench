import nextEnv from "@next/env";
import { writeFileSync } from "node:fs";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl } from "../src/lib/env";
import { makeWorkedExample } from "../src/lib/worked-example";

nextEnv.loadEnvConfig(process.cwd(), true);

const OUT = "src/lib/worked-example.json";
const personId = Number(process.argv[2]);
const briefId = process.argv[3];
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
if (!Number.isInteger(personId) || briefId === undefined || !databaseUrl.ok) {
  console.error(databaseUrl.ok ? "Usage: pnpm method:example <person id> <dev brief id>" : databaseUrl.problem);
  process.exit(1);
}

const db = connectDatabase(databaseUrl.value);
try {
  const example = await makeWorkedExample(db, personId, briefId, new Date());
  writeFileSync(OUT, `${JSON.stringify(example, null, 2)}\n`);
  console.log(`Wrote ${example.person.name}, of ${briefId}'s answer key, to ${OUT}.`);
} finally {
  await db.destroy();
}
