import nextEnv from "@next/env";
import { parseArgs } from "node:util";
import { answerKey, BRIEFS } from "../src/lib/briefs";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl } from "../src/lib/env";
import { generateFirm, writeFirm } from "../src/lib/firm";

nextEnv.loadEnvConfig(process.cwd(), true);

const { values } = parseArgs({ options: { size: { type: "string" }, seed: { type: "string", default: "1" } } });
const size = Number(values.size);
const seed = Number(values.seed);
if (!Number.isInteger(size) || size < 1 || !Number.isInteger(seed)) {
  console.error("Usage: pnpm generate --size 200 [--seed 1]");
  process.exit(1);
}
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
if (!databaseUrl.ok) {
  console.error(databaseUrl.problem);
  process.exit(1);
}

const firm = generateFirm({ seed, size, briefs: BRIEFS });
const db = connectDatabase(databaseUrl.value);
try {
  await writeFirm(db, firm, BRIEFS);
} finally {
  await db.destroy();
}
console.log(`Wrote a firm of ${size} people and ${firm.companies.length} companies from seed ${seed}.`);
for (const brief of BRIEFS) {
  const plants = firm.plants.filter((plant) => plant.briefId === brief.id);
  const nearMisses = plants.filter((plant) => plant.broken !== null).length;
  console.log(
    `${brief.id}: answer key of ${answerKey(brief.rule, firm).length} people, ` +
      `${plants.length - nearMisses} planted matches, ${nearMisses} planted near-misses`,
  );
}
