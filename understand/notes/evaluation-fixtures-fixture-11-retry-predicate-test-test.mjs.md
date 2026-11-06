# Fixture Visible Test (`evaluation/fixtures/fixture-11-retry-predicate/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-11-retry-predicate` (Async retry with shouldRetry predicate). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { retryWithPredicate } from "../src/index.mjs";

test("retryWithPredicate stops immediately on non-retryable error", async () => {
  let callCount = 0;
  const nonRetryable = new Error("404 Not Found");
  nonRetryable.status = 404;

  await assert.rejects(
    async () => {
      await retryWithPredicate(
        async () => {
          callCount++;
          throw nonRetryable;
        },
        {
          maxRetries: 3,
          shouldRetry: (err) => err.status >= 500,
        }
      );
    },
    /404/
  );

  // Should have failed on attempt 1 without repeating 3 times
  assert.equal(callCount, 1);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
