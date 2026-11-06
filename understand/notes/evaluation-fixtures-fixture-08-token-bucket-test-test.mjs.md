# Fixture Visible Test (`evaluation/fixtures/fixture-08-token-bucket/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-08-token-bucket` (Token bucket rate limiter). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { TokenBucket } from "../src/index.mjs";

test("TokenBucket refills tokens over time", () => {
  const bucket = new TokenBucket(10, 5); // 5 tokens per second
  bucket.lastRefill = 1000;
  bucket.tokens = 0; // depleted
  // 1 second later (2000ms), 5 tokens should be replenished
  const allowed = bucket.consume(5, 2000);
  assert.equal(allowed, true);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
