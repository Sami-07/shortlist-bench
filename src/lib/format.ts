// How the site writes money, time and dates. It imports nothing, so any component can use it,
// whether it is drawn on the server or in the browser.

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
