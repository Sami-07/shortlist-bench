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

// Three criteria each, three of every field across the fourteen, with values chosen from the
// fields' own lists and none that a dev brief or the prompts' examples use.
export const JUDGE_SEARCHES: JudgeSearch[] = [
  {
    id: "J01",
    family: 5,
    sentence: "Heads of product at some point between 2012 and 2015",
    criteria: [job("years", "2012-2015"), job("function", "Product"), job("level", "VP")],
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
    id: "J03",
    family: 6,
    sentence: "From a Series C company with $50-100M revenue, wanting an SVP product job next",
    criteria: [job("funding_stage", "Series C"), job("revenue", "$50-100M"), said("next_role", "SVP Product")],
    rule: { wantsNext: { function: "Product", level: "SVP" } },
  },
  {
    id: "J04",
    family: 2,
    sentence: "Customer success people who are open to a move and would relocate to Denver",
    criteria: [job("function", "Customer Success"), said("availability", "open"), said("relocation", "Denver")],
    rule: { availability: "open", relocatesTo: "Denver" },
  },
  {
    id: "J05",
    family: 2,
    sentence: "Chief officers who are settled where they are and expect under $400k",
    criteria: [job("level", "C-level"), said("availability", "settled"), said("pay", "under $400k")],
    rule: { availability: "settled", payUnderK: 400 },
  },
  {
    id: "J06",
    family: 2,
    sentence: "Edtech people expecting under $350k who would move to San Francisco",
    criteria: [job("industry", "edtech"), said("pay", "under $350k"), said("relocation", "San Francisco")],
    rule: { payUnderK: 350, relocatesTo: "San Francisco" },
  },
  {
    id: "J07",
    family: 3,
    sentence: "Interviewed for one of our VP finance searches but not placed over compensation, from a company headquartered in New York, expecting under $400k",
    criteria: [
      said("past_search", "interviewed or further in a VP Finance search, not placed, because of compensation"),
      job("headquarters", "New York"),
      said("pay", "under $400k"),
    ],
    rule: { candidacy: { search: { function: "Finance", level: "VP" }, reached: "interviewed", reason: "compensation" }, payUnderK: 400 },
  },
  {
    id: "J08",
    family: 3,
    sentence: "Shortlisted for one of our VP sales searches where the client chose someone else, from a venture-backed company, wanting an SVP sales job next",
    criteria: [
      said("past_search", "shortlisted or further in a VP Sales search, not placed, because the client chose someone else"),
      job("ownership", "venture-backed"),
      said("next_role", "SVP Sales"),
    ],
    rule: {
      candidacy: { search: { function: "Sales", level: "VP" }, reached: "shortlisted", reason: "client chose someone else" },
      wantsNext: { function: "Sales", level: "SVP" },
    },
  },
  {
    id: "J09",
    family: 3,
    sentence: "Screened for one of our VP customer success searches and withdrew, now settled, from a company with $100-500M revenue",
    criteria: [
      said("past_search", "screened or further in a VP Customer Success search, not placed, because the candidate withdrew"),
      said("availability", "settled"),
      job("revenue", "$100-500M"),
    ],
    rule: { candidacy: { search: { function: "Customer Success", level: "VP" }, reached: "screened", reason: "candidate withdrew" }, availability: "settled" },
  },
  {
    id: "J10",
    family: 4,
    sentence: "Currently an SVP at a healthtech company",
    criteria: [job("years", "current"), job("level", "SVP"), job("industry", "healthtech")],
    rule: {},
  },
  {
    id: "J11",
    family: 6,
    sentence: "People in sales at bootstrapped companies of 50 to 199 people",
    criteria: [job("function", "Sales"), job("ownership", "bootstrapped"), job("headcount", "50 to 199")],
    rule: {},
  },
  {
    id: "J12",
    family: 6,
    sentence: "From a Series D+ company with $10-50M revenue who would move to Austin",
    criteria: [job("funding_stage", "Series D+"), job("revenue", "$10-50M"), said("relocation", "Austin")],
    rule: { relocatesTo: "Austin" },
  },
  {
    id: "J13",
    family: 6,
    sentence: "From public companies of 1,001 to 5,000 people headquartered in Los Angeles",
    criteria: [job("ownership", "public"), job("headcount", "1,001 to 5,000"), job("headquarters", "Los Angeles")],
    rule: {},
  },
  {
    id: "J14",
    family: 6,
    sentence: "From Seed-stage companies headquartered in Seattle, wanting a senior director of engineering job next",
    criteria: [job("funding_stage", "Seed"), job("headquarters", "Seattle"), said("next_role", "Senior Director Engineering")],
    rule: { wantsNext: { function: "Engineering", level: "Senior Director" } },
  },
];
