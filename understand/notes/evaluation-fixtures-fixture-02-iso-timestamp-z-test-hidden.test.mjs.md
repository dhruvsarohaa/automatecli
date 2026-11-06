# Fixture Hidden Test (`evaluation/fixtures/fixture-02-iso-timestamp-z/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-02-iso-timestamp-z` (ISO timestamp formatting). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { formatUtcIso } from "../src/index.mjs";

test("hidden: zero pads single digit months, days, times, and milliseconds in UTC", () => {
  const d1 = new Date(Date.UTC(2026, 0, 5, 3, 4, 7, 9));
  assert.equal(formatUtcIso(d1), "2026-01-05T03:04:07.009Z");

  const d2 = new Date(Date.UTC(1999, 11, 31, 23, 59, 59, 999));
  assert.equal(formatUtcIso(d2), "1999-12-31T23:59:59.999Z");
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
