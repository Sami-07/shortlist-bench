export const ANTHROPIC_VERSION = "2026-10-21";

// A provider may ask for a long wait; past this the job would sit idle rather than fail clearly.
const MAX_RETRY_AFTER_MS = 60_000;

export type RetryOptions = {
  retries: number;
  retryOn: (status: number) => boolean;
  timeoutMs: number;
  sleep?: (ms: number) => Promise<void>;
  // Called before every attempt, for pacing requests to a rate limit.
  beforeEach?: () => Promise<void>;
};

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// POSTs a JSON body, waiting and trying again on the statuses `retryOn` accepts, as long as the
// provider's retry-after (capped) or an exponential backoff says. Returns the last status and body.
export async function postWithRetry(
  fetch: typeof globalThis.fetch,
  url: string,
  headers: Record<string, string>,
  body: string,
  options: RetryOptions,
): Promise<{ status: number; text: string }> {
  const sleep = options.sleep ?? wait;
  for (let retry = 0; ; retry++) {
    await options.beforeEach?.();
    const response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const text = await response.text();
    if (options.retryOn(response.status) && retry < options.retries) {
      const seconds = Number(response.headers.get("retry-after"));
      await sleep(Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 2 ** retry * 1000, MAX_RETRY_AFTER_MS));
      continue;
    }
    return { status: response.status, text };
  }
}
