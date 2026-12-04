/** Request, failure and session helpers shared by the hosted console components. Nothing here touches React or the DOM,
 * so the failure wording and the session clock can be exercised in Node. */
export type Query<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "error"; message: string; retryable: boolean };
export type Access = { token: string; revision: number; onExpired: () => void; onForbidden?: () => void };
export type Failure = { message: string; retryable: boolean };

export function hostedFetch(path: string, token: string, signal: AbortSignal, body?: object, timeoutMs = 12_000) {
  return fetch(path, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) },
    ...(body && { method: "POST", body: JSON.stringify(body) }),
    cache: "no-store", credentials: "omit", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  });
}

/** The error code from a JSON failure body, or undefined when the body is missing or not JSON. */
export async function failureCode(response: Response): Promise<string | undefined> {
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : undefined;
}

/** A 401 ends the session. A 403 with `access_denied` means membership changed under the open view. */
export function reportDenied(access: Pick<Access, "onExpired" | "onForbidden">, status: number, error?: unknown) {
  if (status === 401) access.onExpired();
  if (status === 403 && error === "access_denied") access.onForbidden?.();
}

const loadFailure = "The service could not load this view.";

/** Wording for a failed read. Permanent refusals are not retryable, so the view does not offer a pointless retry. */
export function readFailure(status: number, error?: unknown): Failure {
  if (status === 403) return { message: "Your access to this view has changed.", retryable: false };
  if (error === "runner_enrollment_not_enabled") return { message: "Device enrollment is unavailable for this service.", retryable: false };
  if (error === "secret_service_not_enabled") return { message: "Secrets are unavailable for this service.", retryable: false };
  if (error === "execution_configuration_required") return { message: "This draft is waiting for an approved execution configuration from its runner.", retryable: false };
  if (error === "invalid_input") return { message: "This listing exceeds the service limit.", retryable: false };
  if (status === 404) return { message: "This item is no longer available. Refresh the workspace to see what changed.", retryable: false };
  if (status === 429) return { message: `${loadFailure} The service is busy, so wait a moment before trying again.`, retryable: true };
  if (error === "identity_unavailable") return { message: `${loadFailure} Sign-in verification is temporarily unavailable.`, retryable: true };
  return { message: loadFailure, retryable: true };
}

export function isTimeout(cause: unknown) {
  return cause instanceof DOMException && cause.name === "TimeoutError";
}

/** Wording when no response arrived: the request timed out or the network is down. */
export function networkFailure(cause?: unknown): Failure {
  return { message: isTimeout(cause) ? `${loadFailure} The service took too long to respond.` : `${loadFailure} Check your connection.`, retryable: true };
}

/** Milliseconds until a sign-in token expires, or undefined when the expiry is unknown (operator-issued tokens). Never negative. */
export function sessionDelay(expiresAt: number | undefined, now: number) {
  if (expiresAt === undefined || !Number.isFinite(expiresAt)) return undefined;
  return Math.max(0, expiresAt - now);
}

/** True when a preview's expiry has passed, or cannot be read. An unreadable expiry is never treated as still valid. */
export function previewExpired(expiresAt: string, now: number) {
  const end = Date.parse(expiresAt);
  return Number.isNaN(end) || end <= now;
}

/** The address for a link, only if it is a plain HTTPS URL without credentials. Anything else is not rendered as a link. */
export function safeHttpsUrl(value: unknown) {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

/** Timers cannot wait longer than a signed 32-bit millisecond count. */
export const longestTimer = 2 ** 31 - 1;

export type Outcome<T> = { ok: true; data: T | null } | { ok: false; status: number; error?: string };

/** One POST. A refusal reports a 401 or `access_denied` to the session before returning, unless the request was cancelled. */
export async function postJson<T>(path: string, access: Access, signal: AbortSignal, body: object = {}, timeoutMs?: number): Promise<Outcome<T>> {
  const response = await hostedFetch(path, access.token, signal, body, timeoutMs);
  if (response.ok) return { ok: true, data: await response.json().catch(() => null) as T | null };
  const error = await failureCode(response);
  if (!signal.aborted) reportDenied(access, response.status, error);
  return { ok: false, status: response.status, error };
}
