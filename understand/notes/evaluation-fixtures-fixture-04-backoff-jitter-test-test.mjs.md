# Fixture Visible Test (`evaluation/fixtures/fixture-04-backoff-jitter/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-04-backoff-jitter` (Exponential backoff calculation with jitter). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { computeBackoff } from "../src/index.mjs";

test("computeBackoff caps delay at maxDelay", () => {
  // At attempt 10, 100 * 2^10 = 102400 > maxDelay 5000
  // With randomFn returning 1.0, it should be capped at 5000
  const delay = computeBackoff(10, 100, 5000, () => 1.0);
  assert.equal(delay, 5000);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
