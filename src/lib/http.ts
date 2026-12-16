export const ANTHROPIC_VERSION = "2026-10-21";

// A provider may ask for a long wait; past this the job would sit idle rather than fail clearly.
const MAX_RETRY_AFTER_MS = 60_000;

export type RetryOptions = {
  retries: number;
  retryOn: (status: number) => boolean;
  timeoutMs: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  // Called before every attempt, for pacing requests to a rate limit.
  beforeEach?: () => Promise<void>;
};

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// What Node's fetch throws when a request got no answer: a TimeoutError from AbortSignal.timeout(),
// "fetch failed" when the connection could not be made or dropped before the reply, and
// "terminated" when it dropped during the reply.
function isLostRequest(error: unknown): boolean {
  if (error instanceof DOMException) return error.name === "TimeoutError";
  return error instanceof TypeError && (error.message === "fetch failed" || error.message === "terminated");
}

// Thrown by sendWithRetry when a request got no answer. latencyMs is the time it took less the
// attempts refused with 429 and the waits after them, as for a request that was answered.
export class LostRequestError extends Error {
  override name = "LostRequestError";
  constructor(
    readonly latencyMs: number,
    cause: unknown,
  ) {
    super(`The request got no answer (${cause instanceof Error ? cause.message : String(cause)})`, { cause });
  }
}

// POSTs a JSON body, or GETs when body is null, waiting and trying again on the statuses `retryOn`
// accepts, as long as the provider's retry-after (capped) or an exponential backoff says. Returns
// the last status and body, and rateLimitedMs: the time spent on attempts refused with 429 and the
// waits after them. Throws LostRequestError when a request gets no answer.
export async function sendWithRetry(
  fetch: typeof globalThis.fetch,
  url: string,
  headers: Record<string, string>,
  body: string | null,
  options: RetryOptions,
): Promise<{ status: number; text: string; rateLimitedMs: number }> {
  const sleep = options.sleep ?? wait;
  const now = options.now ?? (() => performance.now());
  const started = now();
  let rateLimitedMs = 0;
  for (let retry = 0; ; retry++) {
    await options.beforeEach?.();
    const attemptStarted = now();
    let response: Response;
    let text: string;
    try {
      const signal = AbortSignal.timeout(options.timeoutMs);
      response = await fetch(
        url,
        body === null ? { headers, signal } : { method: "POST", headers: { ...headers, "content-type": "application/json" }, body, signal },
      );
      text = await response.text();
    } catch (error) {
      if (isLostRequest(error)) throw new LostRequestError(now() - started - rateLimitedMs, error);
      throw error;
    }
    if (options.retryOn(response.status) && retry < options.retries) {
      const seconds = Number(response.headers.get("retry-after"));
      await sleep(Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 2 ** retry * 1000, MAX_RETRY_AFTER_MS));
      if (response.status === 429) rateLimitedMs += now() - attemptStarted;
      continue;
    }
    return { status: response.status, text, rateLimitedMs };
  }
}
