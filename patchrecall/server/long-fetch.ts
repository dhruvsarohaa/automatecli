// A fetch for model calls that may legitimately take longer than five minutes.
//
// Node's built-in fetch gives up when no response headers arrive within 300 s (undici's headersTimeout) and cannot be told otherwise
// without a package this app does not depend on. A non-streaming request to a local model sends no headers until the whole answer is
// generated, so a slow 7B model on a laptop was cut off at 300 s with "fetch failed" whatever the run's time limit said. This sends the
// same request over node:http, which has no such limit, and returns an ordinary Response. The caller's AbortSignal (its time limit and
// the user's cancel button) is the only clock.
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";

/** The longest a request can take before the built-in fetch gives up by itself. */
export const BUILTIN_FETCH_LIMIT_MS = 300_000;

export type LongFetchInit = { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; direct?: boolean };

/** Shorter limits are served well by the built-in fetch; only a longer one needs this. Never follows redirects, like `redirect: "error"`. */
export function longFetch(input: URL | string, init: LongFetchInit = {}): Promise<Response> {
  const target = new URL(input), { signal } = init;
  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const body = init.body === undefined ? undefined : Buffer.from(init.body);
    const request = (target.protocol === "https:" ? https : http).request(target, {
      method: init.method ?? "GET",
      ...(init.direct ? { agent: false } : {}),
      headers: { ...init.headers, ...(body ? { "Content-Length": String(body.byteLength) } : {}) },
    }, incoming => {
      const status = incoming.statusCode ?? 0;
      if (status >= 300 && status < 400) { incoming.resume(); return reject(new TypeError("fetch failed", { cause: new Error("Redirects are not followed for model requests.") })); }
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(name, item);
      const empty = status === 204 || status === 205 || status === 304;
      resolve(new Response(empty ? null : Readable.toWeb(incoming) as unknown as ReadableStream, { status, statusText: incoming.statusMessage, headers }));
    });
    const onAbort = () => request.destroy(signal!.reason instanceof Error ? signal!.reason : new DOMException(String(signal!.reason ?? "aborted"), "AbortError"));
    signal?.addEventListener("abort", onAbort, { once: true });
    request.once("close", () => signal?.removeEventListener("abort", onAbort));
    request.once("error", error => reject(signal?.aborted ? signal.reason : new TypeError("fetch failed", { cause: error })));
    request.end(body);
  });
}
