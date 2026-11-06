import * as config from "./config.js";

// Fixed-window rate limiting: how many requests a client may make per window.
export function allow(count) {
  const limit = Number(config.get("RATE_LIMIT", 5));
  return count < limit;
}
