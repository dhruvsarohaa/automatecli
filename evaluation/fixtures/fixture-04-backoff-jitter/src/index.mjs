export function computeBackoff(attempt, baseDelay = 100, maxDelay = 10000, randomFn = Math.random) {
  // BUG: grows without cap and lacks jitter
  return baseDelay * (2 ** attempt);
}
