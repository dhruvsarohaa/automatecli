import { HttpStatusError, parseRetryAfter, withRetry, type RetryOptions } from "./retry";
import { openaiBase, withScheme } from "./endpoint-forms";
import { longFetch } from "./long-fetch";

/** Validates a model endpoint. A missing scheme is filled in first (http:// for this machine, https:// otherwise), so it never makes an endpoint more permissive. */
export function modelEndpoint(value: string): URL {
  let url: URL;
  try { url = new URL(withScheme(value)); } catch { throw new Error("Set a valid model endpoint, for example http://127.0.0.1:11434/v1."); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password || url.search || url.hash) {
    throw new Error("Use HTTPS or a loopback HTTP model endpoint, without embedded credentials, query parameters or fragments.");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + "/";
  return url;
}

/** An OpenAI-compatible endpoint as a base to resolve `models` and `chat/completions` against: the checks of modelEndpoint, and `/v1` when the path was left off. */
export function openaiEndpoint(value: string): URL {
  return new URL(openaiBase(modelEndpoint(value).href) + "/");
}

export function endpointLocation(value: string): string {
  try {
    const url = modelEndpoint(value);
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ? "Loopback endpoint" : "Remote endpoint";
  } catch { return "Endpoint not configured"; }
}

/** Host (and port) of an endpoint, for records. Never the path, credentials or query, and null when it is not a URL. */
export function endpointHost(value?: string): string | null {
  try { return value ? new URL(withScheme(value)).host || null : null; } catch { return null; }
}

export type ModelRetry = Pick<RetryOptions, "policy" | "onRetry" | "deps"> & { aroundAttempt?: <T>(operation: () => Promise<T>) => Promise<T> };

/**
 * Bounds both successful and error bodies, including chunked responses without Content-Length.
 * With `retry`, a transient failure (429, 5xx, a dropped connection) is repeated under that policy. Only pass it for a request that
 * reads and answers: the whole request, body included, is sent again.
 */
export async function modelJson(url: URL, init: RequestInit, signal: AbortSignal, limit = 262_144, retry?: ModelRetry): Promise<unknown> {
  if (!retry) return modelJsonOnce(url, init, signal, limit);
  return withRetry(() => retry.aroundAttempt ? retry.aroundAttempt(() => modelJsonOnce(url, init, signal, limit)) : modelJsonOnce(url, init, signal, limit), { ...retry, signal });
}

async function modelJsonOnce(url: URL, init: RequestInit, signal: AbortSignal, limit: number): Promise<unknown> {
  // Not the built-in fetch: it abandons a request that has had no response headers for 300 s, and a local model answering a long review needs longer. The caller's signal is the time limit.
  const response = await longFetch(url, { method: init.method, headers: init.headers as Record<string, string> | undefined, body: init.body as string | undefined, signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpStatusError(`Model endpoint returned HTTP ${response.status}. Check the model, endpoint, authentication and provider availability.`, response.status, parseRetryAfter(response.headers.get("retry-after")));
  }
  return readModelResponse(response, limit);
}

export async function readModelResponse(response: Response, limit = 262_144): Promise<unknown> {
  if (!response.body) throw new Error("Model endpoint returned an empty response.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Model response exceeded the bounded response limit. No complete review was recorded.");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("Model endpoint did not return valid JSON."); }
}
