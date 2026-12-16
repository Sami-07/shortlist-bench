import type { Rule } from "./briefs";
import type { Criterion } from "./funnel-criteria";

// A search written for the judge check only, never a dev or test brief, given as ready-made
// criteria so no parser stands between the search and the judge. family is the brief family (1 to
// 6) whose difficulty it shares. The rule holds only the conditions criteriaTruth reads for the
// criteria that are not about a job (relocation, availability, pay, the job wanted next and past
// searches); job criteria are judged from the criteria themselves. Every criterion is a must-have.
export type JudgeSearch = { id: string; family: number; sentence: string; criteria: Criterion[]; rule: Rule };

const job = (field: Criterion["field"], ...value: string[]): Criterion => ({ kind: "structured", field, value, mustHave: true });
const said = (field: Criterion["field"], value: string): Criterion => ({ kind: "semantic", field, value: [value], mustHave: true });

// Three criteria each and three of every field across the fourteen. Each sentence says exactly what
// its criteria accept: a job criterion with no years is met by any job the person held, so the
// sentence says "has worked", and a level or availability is the very values listed.
export const JUDGE_SEARCHES: JudgeSearch[] = [
  {
    id: "J01",
    family: 5,
    sentence: "Heads of product at some point between 2012 and 2015",
    criteria: [job("years", "2012-2015"), job("function", "Product"), job("level", "VP", "SVP")],
    rule: {},
  },
  {
    id: "J02",
    family: 1,
    sentence: "Worked at an e-commerce company of 501 to 1,000 people at some point from 2009 to 2012",
    criteria: [job("years", "2009-2012"), job("industry", "e-commerce"), job("headcount", "501 to 1,000")],
    rule: {},
  },
  {
    id: "J04",
    family: 2,
    sentence: "Has worked in customer success, is open to hearing about jobs but not actively looking, and would relocate to Denver",
    criteria: [job("function", "Customer Success"), said("availability", "open"), said("relocation", "Denver")],
    rule: { availability: "open", relocatesTo: "Denver" },
  },
  {
    id: "J05",
    family: 2,
    sentence: "Has been a chief officer, is settled where they are and expects under $400k",
    criteria: [job("level", "C-level"), said("availability", "settled"), said("pay", "under $400k")],
    rule: { availability: "settled", payUnderK: 400 },
  },
  {
    id: "J06",
    family: 2,
    sentence: "Has worked at an edtech company, expects under $350k and would move to San Francisco",
    criteria: [job("industry", "edtech"), said("pay", "under $350k"), said("relocation", "San Francisco")],
    rule: { payUnderK: 350, relocatesTo: "San Francisco" },
  },
  {
    id: "J07",
    family: 3,
    sentence: "Interviewed for one of our VP finance searches but not placed because of timing, has worked at a company headquartered in New York, and expects under $400k",
    criteria: [
      said("past_search", "interviewed or further in a VP Finance search, not placed, because of timing"),
      job("headquarters", "New York"),
      said("pay", "under $400k"),
    ],
    rule: { candidacy: { search: { function: "Finance", level: "VP" }, reached: "interviewed", reason: "timing" }, payUnderK: 400 },
  },
  {
    id: "J09",
    family: 3,
    sentence: "Screened for one of our VP customer success searches and withdrew, now settled, and has worked at a company with $100-500M revenue",
    criteria: [
      said("past_search", "screened or further in a VP Customer Success search, not placed, because the candidate withdrew"),
      said("availability", "settled"),
      job("revenue", "$100-500M"),
    ],
    rule: { candidacy: { search: { function: "Customer Success", level: "VP" }, reached: "screened", reason: "candidate withdrew" }, availability: "settled" },
  },
  {
    id: "J12",
    family: 6,
    sentence: "Has worked at a Series D+ company with $10-50M revenue and would move to Austin",
    criteria: [job("funding_stage", "Series D+"), job("revenue", "$10-50M"), said("relocation", "Austin")],
    rule: { relocatesTo: "Austin" },
  },
  {
    id: "J14",
    family: 6,
    sentence: "Has worked at a Seed-stage company headquartered in Seattle and wants a senior director of engineering job next",
    criteria: [job("funding_stage", "Seed"), job("headquarters", "Seattle"), said("next_role", "Senior Director Engineering")],
    rule: { wantsNext: { function: "Engineering", level: "Senior Director" } },
  },
  {
    id: "J15",
    family: 4,
    sentence: "Was a senior director at an HR tech company at some point from 2024 to 2026",
    criteria: [job("years", "2024-2026"), job("level", "Senior Director"), job("industry", "HR tech")],
    rule: {},
  },
  {
    id: "J16",
    family: 3,
    sentence: "Contacted for one of our SVP marketing searches and not placed because of timing, has worked at a public company, and wants an SVP marketing job next",
    criteria: [
      said("past_search", "contacted or further in an SVP Marketing search, not placed, because of timing"),
      job("ownership", "public"),
      said("next_role", "SVP Marketing"),
    ],
    rule: {
      candidacy: { search: { function: "Marketing", level: "SVP" }, reached: "contacted", reason: "timing" },
      wantsNext: { function: "Marketing", level: "SVP" },
    },
  },
  {
    id: "J17",
    family: 6,
    sentence: "Has worked in marketing at a bootstrapped company headquartered in Chicago",
    criteria: [job("function", "Marketing"), job("ownership", "bootstrapped"), job("headquarters", "Chicago")],
    rule: {},
  },
  {
    id: "J18",
    family: 6,
    sentence: "Has worked at a Series B company with $10-50M revenue and under 50 people",
    criteria: [job("funding_stage", "Series B"), job("revenue", "$10-50M"), job("headcount", "under 50")],
    rule: {},
  },
  {
    id: "J19",
    family: 6,
    sentence: "Has worked at a venture-backed company of under 50 people and wants a VP engineering job next",
    criteria: [job("ownership", "venture-backed"), job("headcount", "under 50"), said("next_role", "VP Engineering")],
    rule: { wantsNext: { function: "Engineering", level: "VP" } },
  },
];
