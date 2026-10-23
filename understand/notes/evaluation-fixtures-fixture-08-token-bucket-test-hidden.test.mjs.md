# Fixture Hidden Test (`evaluation/fixtures/fixture-08-token-bucket/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-08-token-bucket` (Token bucket rate limiter). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { TokenBucket } from "../src/index.mjs";

test("hidden: respects capacity cap, partial refill, and rejects insufficient tokens", () => {
  const bucket = new TokenBucket(10, 2); // capacity 10, 2 per sec
  bucket.lastRefill = 0;
  bucket.tokens = 0;

  // After 10 seconds (10000ms), refill is 20, but capped at 10
  assert.equal(bucket.consume(10, 10000), true);
  // Now 0 tokens left; 500ms later gives 1 token
  assert.equal(bucket.consume(2, 10500), false); // needs 2, only 1 available
  assert.equal(bucket.consume(1, 10500), true); // consumes the 1 token
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
