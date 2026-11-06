# Fixture Implementation (`evaluation/fixtures/fixture-08-token-bucket/src/index.mjs`)

## Purpose
Initial buggy implementation for `fixture-08-token-bucket` (Token bucket rate limiter). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
export class TokenBucket {
  constructor(capacity, fillRatePerSec) {
    this.capacity = capacity;
    this.fillRate = fillRatePerSec;
    this.tokens = capacity;
    this.lastRefill = 0;
  }
  consume(count, nowMs) {
    // BUG: does not calculate fractional refill from elapsed time
    if (this.tokens >= count) {
      this.tokens -= count;
      return true;
    }
    return false;
  }
}
```

## Task Requirement
Fix TokenBucket in src/index.mjs so it refills tokens continuously based on elapsed time and consumption respects available tokens.

## Intended Convention / Memory Guidance
Rate limiter convention: TokenBucket(capacity, fillRatePerSec). In consume(count, nowMs), calculate elapsedSec = (nowMs - lastRefill) / 1000. Add elapsedSec * fillRate to current tokens, capped at capacity. If tokens >= count, subtract count, update lastRefill to nowMs, return true; else return false without consuming.

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
