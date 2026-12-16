import type { Rule } from "./briefs";
import type { Criterion } from "./funnel-criteria";

// A search written for the judge check only, never a dev or test brief, given as ready-made
// criteria so no parser stands between the search and the judge. family is the brief family (1 to
// 6) whose difficulty it shares. The rule holds only the conditions criteriaTruth reads for the
// criteria that are not about a job (relocation, availability, pay, the job wanted next and past
// searches); job criteria are judged from the criteria themselves.
export type JudgeSearch = { id: string; family: number; sentence: string; criteria: Criterion[]; rule: Rule };

export const JUDGE_SEARCHES: JudgeSearch[] = [];
