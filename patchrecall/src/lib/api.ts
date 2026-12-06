/** A failed request, with the HTTP status when the server answered at all. */
export class ApiError extends Error {
  constructor(message: string, readonly status?: number) { super(message); this.name = "ApiError"; }
}

function describeFailure(status: number, statusText: string) {
  return `The local server answered ${status}${statusText ? ` ${statusText}` : ""} without an error message.`;
}

/**
 * Calls the local API. Every failure reads as a sentence the interface can show as it is:
 * an unreachable server, a non-JSON answer (a proxy page, an empty body) and a server error
 * message are told apart instead of surfacing as "Failed to fetch" or a JSON parse error.
 * An aborted request rethrows the abort reason so callers can tell cancellation from failure.
 */
export async function api<T>(route: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${route}`, data === undefined ? { cache: "no-store", signal } : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data), signal,
    });
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    throw new ApiError("Could not reach the local server. Check that AutomateCLI is still running, then try again.");
  }
  const text = await response.text().catch(() => "");
  let result: unknown;
  if (text) {
    try { result = JSON.parse(text); } catch {
      throw new ApiError(response.ok ? "The local server sent a response this page could not read. Reload the page and try again." : describeFailure(response.status, response.statusText), response.status);
    }
  }
  if (!response.ok) {
    const message = result && typeof result === "object" && typeof (result as { error?: unknown }).error === "string" ? (result as { error: string }).error : "";
    throw new ApiError(message || describeFailure(response.status, response.statusText), response.status);
  }
  return (result ?? {}) as T;
}
