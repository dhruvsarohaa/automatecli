# Fixture Hidden Test (`evaluation/fixtures/fixture-04-backoff-jitter/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-04-backoff-jitter` (Exponential backoff calculation with jitter). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { computeBackoff } from "../src/index.mjs";

test("hidden: respects jitter randomFn across attempts", () => {
  // attempt 0: base 100 * 2^0 = 100. random 0.5 => 50
  assert.equal(computeBackoff(0, 100, 5000, () => 0.5), 50);
  // attempt 2: base 100 * 2^2 = 400. random 0.25 => 100
  assert.equal(computeBackoff(2, 100, 5000, () => 0.25), 100);
  // attempt 10: capped at 2000. random 0.75 => 1500
  assert.equal(computeBackoff(10, 100, 2000, () => 0.75), 1500);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
