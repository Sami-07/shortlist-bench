import type { Criterion, CriterionField } from "./funnel-criteria";
import type { EvidenceSource } from "./search-detail";

// How the site writes money, time, dates, criteria and where evidence comes from. Besides types it
// imports nothing, so any component can use it, whether it is drawn on the server or in the browser.

const usdFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumSignificantDigits: 2,
});
export const formatUsd = (amount: number) => (amount === 0 ? "$0" : usdFormat.format(amount));

export function formatLatency(ms: number | null): string {
  if (ms === null) return "Not measured";
  return ms < 1_000 ? `${Math.round(ms)} ms` : `${(ms / 1_000).toFixed(1)} s`;
}

// In UTC, so a date such as "2025-03-02" reads the same wherever the page is drawn.
const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
export const formatDate = (date: Date | string) => dateFormat.format(new Date(date));

export function sourceWords(source: EvidenceSource): string {
  switch (source.kind) {
    case "profile":
      return "Profile";
    case "note":
      return `Note, ${formatDate(source.date)}`;
    case "past_search":
      return `Past search, ${source.year}`;
    case "company":
      return `Company record: ${source.name}`;
  }
}

export const FIELD_NAMES: Record<CriterionField, string> = {
  years: "In the job",
  function: "Function",
  level: "Level",
  industry: "Industry",
  funding_stage: "Funding stage",
  ownership: "Ownership",
  revenue: "Revenue",
  headcount: "Company size",
  headquarters: "Headquarters",
  relocation: "Would move to",
  availability: "Availability",
  pay: "Pay",
  next_role: "Wants next",
  past_search: "Past search with us",
  other: "Other",
};

// A years value is "current" or a range such as "2019-2022".
export const valueWords = (criterion: Criterion) =>
  criterion.value
    .map((value) => (criterion.field !== "years" ? value : value === "current" ? "now" : value.replace("-", " to ")))
    .join(" or ");

export const criterionWords = (criterion: Criterion) => `${FIELD_NAMES[criterion.field]} ${valueWords(criterion)}`;
