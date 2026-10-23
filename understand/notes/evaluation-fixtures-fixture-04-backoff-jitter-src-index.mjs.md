# Fixture Implementation (`evaluation/fixtures/fixture-04-backoff-jitter/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-04-backoff-jitter` (Exponential backoff calculation with jitter). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export function computeBackoff(attempt, baseDelay = 100, maxDelay = 10000, randomFn = Math.random) {
  // BUG: grows without cap and lacks jitter
  return baseDelay * (2 ** attempt);
}
```

## Task Requirement
Fix computeBackoff in src/index.mjs so it applies capped exponential backoff with full jitter in range [0, min(maxDelay, baseDelay * 2^attempt)].

## Intended Convention / Memory Guidance
Retry convention: Exponential backoff delay must be calculated as temp = min(maxDelay, baseDelay * (2 ** attempt)), then multiplied by a random factor or random int in [0, temp]. If randomFn is provided, use randomFn() in [0, 1).

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
