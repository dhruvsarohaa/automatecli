# Fixture Hidden Test (`evaluation/fixtures/fixture-11-retry-predicate/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-11-retry-predicate` (Async retry with shouldRetry predicate). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { retryWithPredicate } from "../src/index.mjs";

test("hidden: retries retryable errors up to maxRetries then succeeds or throws", async () => {
  let attempts = 0;
  const result = await retryWithPredicate(
    async () => {
      attempts++;
      if (attempts < 3) {
        const err = new Error("503 Unavailable");
        err.status = 503;
        throw err;
      }
      return "success";
    },
    { maxRetries: 3, shouldRetry: (err) => err.status >= 500 }
  );
  assert.equal(result, "success");
  assert.equal(attempts, 3);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
