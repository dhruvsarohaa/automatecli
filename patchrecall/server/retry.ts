// Bounded retries for the one kind of call that is safe to repeat: a model HTTP request that only reads and answers.
// Nothing here wraps an edit process (Aider, an account CLI), because an edit may already have changed files.
import { setTimeout as delay } from "node:timers/promises";

export type RetryPolicy = {
  /** Total attempts, including the first. */
  maxAttempts: number;
  baseDelayMs: number;
  /** Upper bound for one wait, before and after a Retry-After header. */
  maxDelayMs: number;
  /** Time from the first attempt's start after which no further attempt begins, waits included. */
  totalTimeoutMs: number;
  /** 0 waits exactly the exponential delay; 0.5 waits between half of it and all of it. */
  jitter: number;
};

export const MODEL_RETRY_POLICY: RetryPolicy = { maxAttempts: 3, baseDelayMs: 1_000, maxDelayMs: 20_000, totalTimeoutMs: 90_000, jitter: 0.5 };

/**
 * The policy a model call uses. AUTOMATECLI_MODEL_RETRIES=1 turns retries off; 2 to 5 sets the attempts.
 * AUTOMATECLI_MODEL_RETRY_BASE_MS (1 to 5000) shortens the first wait; the tests use it so they do not sit through real backoff.
 */
export function modelRetryPolicy(totalTimeoutMs?: number, env: Record<string, string | undefined> = process.env): RetryPolicy {
  const configured = Number(env.AUTOMATECLI_MODEL_RETRIES), base = Number(env.AUTOMATECLI_MODEL_RETRY_BASE_MS);
  const maxAttempts = Number.isInteger(configured) && configured >= 1 && configured <= 5 ? configured : MODEL_RETRY_POLICY.maxAttempts;
  const baseDelayMs = Number.isFinite(base) && base >= 1 && base <= 5_000 ? base : MODEL_RETRY_POLICY.baseDelayMs;
  return { ...MODEL_RETRY_POLICY, maxAttempts, baseDelayMs, totalTimeoutMs: totalTimeoutMs ?? MODEL_RETRY_POLICY.totalTimeoutMs };
}

export type RetryCause = "rate_limit" | "server_error" | "network" | "timeout";

/** One retry that is about to happen. Callers record it in the run's events and metrics. */
export type RetryEvent = {
  /** The attempt that just failed, starting at 1. */
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  cause: RetryCause;
  status?: number;
  retryAfterMs?: number;
  message: string;
};

export type RetryDeps = {
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
};

/** An HTTP response that was not a success. Carries the status and any Retry-After so the retry loop can read them. */
export class HttpStatusError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs?: number) { super(message); this.name = "HttpStatusError"; }
}

/** Retry-After is either whole seconds or an HTTP date. Returns milliseconds, or undefined when absent or unusable. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  const date = Date.parse(text);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/** The connection or the client gave up waiting for an answer, which is a timeout rather than a dropped link. */
const TIMEOUT_CODES = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
const NETWORK_CODES = new Set(["ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENETUNREACH", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

/** Decides whether a failed model request is worth repeating. 4xx other than 429 never is. */
export function classifyRetry(error: unknown): { retry: boolean; cause?: RetryCause; status?: number; retryAfterMs?: number } {
  const value = error as { status?: number; retryAfterMs?: number; code?: string; name?: string; message?: string; cause?: { code?: string; message?: string } } | null;
  const status = typeof value?.status === "number" ? value.status : undefined;
  if (status !== undefined) {
    if (status === 429) return { retry: true, cause: "rate_limit", status, retryAfterMs: value?.retryAfterMs };
    if (status >= 500 && status < 600 && status !== 501 && status !== 505) return { retry: true, cause: "server_error", status, retryAfterMs: value?.retryAfterMs };
    return { retry: false, status };
  }
  if (value?.name === "AbortError") return { retry: false };
  const codes = [value?.code, value?.cause?.code].filter((code): code is string => typeof code === "string");
  const text = `${value?.message ?? ""} ${value?.cause?.message ?? ""}`;
  if (codes.some(code => NETWORK_CODES.has(code)) || /socket hang up|ECONNRESET|ETIMEDOUT/i.test(text)) return { retry: true, cause: codes.some(code => TIMEOUT_CODES.has(code)) || /ETIMEDOUT/.test(text) ? "timeout" : "network" };
  if (value?.name === "TimeoutError") return { retry: true, cause: "timeout" };
  return { retry: false };
}

/** Exponential delay for the given failed attempt (1-based) with jitter, capped at maxDelayMs. */
export function backoffDelay(attempt: number, policy: RetryPolicy, random: () => number = Math.random): number {
  const exponential = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  return Math.round(exponential * (1 - policy.jitter + policy.jitter * random()));
}

const sleepWithSignal = (ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal });

export type RetryOptions = {
  policy?: RetryPolicy;
  signal?: AbortSignal;
  onRetry?: (event: RetryEvent) => void | Promise<void>;
  deps?: RetryDeps;
};

/**
 * Runs `operation`, repeating it after a transient failure. At most policy.maxAttempts attempts, and none that would start after
 * policy.totalTimeoutMs. A Retry-After longer than the time left, or than maxDelayMs, ends the retrying: the last error is thrown
 * rather than waiting past the cap. A timed-out attempt is repeated only if the cap still has room for one as long. An aborted signal stops everything at once, during a wait too.
 */
export async function withRetry<T>(operation: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const policy = options.policy ?? MODEL_RETRY_POLICY, { signal } = options;
  const sleep = options.deps?.sleep ?? sleepWithSignal, random = options.deps?.random ?? Math.random, now = options.deps?.now ?? Date.now;
  const started = now();
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    const attemptStarted = now();
    try { return await operation(attempt); }
    catch (error) {
      signal?.throwIfAborted();
      const verdict = classifyRetry(error);
      if (!verdict.retry || attempt >= policy.maxAttempts) throw error;
      if (verdict.retryAfterMs !== undefined && verdict.retryAfterMs > policy.maxDelayMs) throw error;
      const wait = Math.max(backoffDelay(attempt, policy, random), verdict.retryAfterMs ?? 0);
      if (now() - started + wait > policy.totalTimeoutMs) throw error;
      // An attempt that timed out already spent a long time without an answer. Repeat it only when what is left of the cap could cover an
      // attempt that long again; otherwise the user waits twice for a reply the model was never going to send in the time given.
      if (verdict.cause === "timeout" && now() - started + wait + (now() - attemptStarted) > policy.totalTimeoutMs) throw error;
      await options.onRetry?.({ attempt, maxAttempts: policy.maxAttempts, delayMs: wait, cause: verdict.cause!, status: verdict.status, retryAfterMs: verdict.retryAfterMs, message: (error as Error)?.message ?? String(error) });
      await sleep(wait, signal);
    }
  }
}

export function describeRetry(event: RetryEvent, label = "Model request"): string {
  const reason = event.status ? `HTTP ${event.status}` : event.cause === "timeout" ? "a timeout" : "a network error";
  return `${label} failed with ${reason}. Retrying in ${(event.delayMs / 1000).toFixed(1)} s (attempt ${event.attempt + 1} of ${event.maxAttempts}).`;
}
