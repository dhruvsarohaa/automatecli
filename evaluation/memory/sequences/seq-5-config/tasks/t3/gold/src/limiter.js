import * as config from "./config.js";

// Fixed-window rate limiting: how many requests a client may make per window.
export function allow(count) {
  const limit = Number(config.get("RATE_LIMIT", 5));
  return count < limit;
}

export function retryDelay(attempt) {
  const base = Number(config.get("BACKOFF_MS", 200));
  return base * 2 ** (attempt - 1);
}
