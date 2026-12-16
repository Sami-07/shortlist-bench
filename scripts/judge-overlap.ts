import nextEnv from "@next/env";
import { answerKey, BRIEFS, type Rule } from "../src/lib/briefs";
import { criteriaTruth, truthFacts } from "../src/lib/criteria-truth";
import { connectDatabase } from "../src/lib/db";
import { readDatabaseUrl } from "../src/lib/env";
import { generateFirm } from "../src/lib/firm";
import { JUDGE_SEARCHES } from "../src/lib/judge-searches";

// Checks, at no cost, that the judge check's own searches are not the dev or test briefs under
// other words. It compares them in code and prints only the ids of the judge check's searches, so
// no brief's sentence or values are ever shown. A search is reported when:
// - the people it matches are the same as a brief's answer key, or overlap it by half or more
//   (shared people over all people in either);
// - the people its job criteria alone match overlap by half or more those a brief's job
//   condition alone matches;
// - one of its other conditions (relocation, availability, pay, the job wanted next, a past
//   search) is exactly a brief's condition of that kind.
nextEnv.loadEnvConfig(process.cwd(), true);
const databaseUrl = readDatabaseUrl("DATABASE_URL", process.env);
if (!databaseUrl.ok) {
  console.error(databaseUrl.problem);
  process.exit(1);
}
const db = connectDatabase(databaseUrl.value);
try {
  const stored = await db.selectFrom("hidden.firm").select(["seed", "people"]).executeTakeFirstOrThrow();
  const firm = generateFirm({ seed: stored.seed, size: stored.people, briefs: BRIEFS });
  const facts = truthFacts(firm);
  const overlap = (a: Set<number>, b: Set<number>) => {
    const shared = [...a].filter((id) => b.has(id)).length;
    const either = new Set([...a, ...b]).size;
    return either === 0 ? 0 : shared / either;
  };
  const OTHER_CONDITIONS = ["relocatesTo", "availability", "payUnderK", "wantsNext", "candidacy"] as const satisfies (keyof Rule)[];

  const briefs = BRIEFS.map((brief) => ({
    set: brief.set,
    rule: brief.rule,
    key: new Set(answerKey(brief.rule, firm)),
    seatPeople: brief.rule.seat ? new Set(answerKey({ seat: brief.rule.seat }, firm)) : null,
  }));
  const findings: string[] = [];
  for (const search of JUDGE_SEARCHES) {
    const meetsAll = new Set<number>();
    const meetsJobs = new Set<number>();
    const jobCriteria = search.criteria.filter((criterion) => criterion.kind === "structured");
    for (const person of firm.people) {
      if (criteriaTruth(search.criteria, person, search.rule, facts).every((isTrue) => isTrue === true)) meetsAll.add(person.id);
      if (jobCriteria.length > 0 && criteriaTruth(jobCriteria, person, {}, facts).every((isTrue) => isTrue === true)) meetsJobs.add(person.id);
    }
    for (const brief of briefs) {
      const share = overlap(meetsAll, brief.key);
      if (share === 1) findings.push(`${search.id}: matches the same people as a ${brief.set} brief`);
      else if (share >= 0.5) findings.push(`${search.id}: matches half or more of the same people as a ${brief.set} brief`);
      if (brief.seatPeople && jobCriteria.length > 0 && overlap(meetsJobs, brief.seatPeople) >= 0.5) {
        findings.push(`${search.id}: its job criteria match half or more of the same people as a ${brief.set} brief's job condition`);
      }
      for (const condition of OTHER_CONDITIONS) {
        const mine = search.rule[condition];
        if (mine !== undefined && JSON.stringify(mine) === JSON.stringify(brief.rule[condition])) {
          findings.push(`${search.id}: its ${condition} condition is a ${brief.set} brief's`);
        }
      }
    }
  }
  console.log(findings.length === 0 ? `None of the ${JUDGE_SEARCHES.length} judge searches is the same as or close to a brief.` : [...new Set(findings)].join("\n"));
  process.exitCode = findings.length === 0 ? 0 : 1;
} finally {
  await db.destroy();
}
