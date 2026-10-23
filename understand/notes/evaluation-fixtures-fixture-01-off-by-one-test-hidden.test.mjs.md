# Fixture Hidden Test (`evaluation/fixtures/fixture-01-off-by-one/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-01-off-by-one` (Array pagination slicing). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { paginateArray } from "../src/index.mjs";

test("hidden: handles boundary, empty, and partial pages", () => {
  const data = [1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual(paginateArray(data, 1, 3), [1, 2, 3]);
  assert.deepEqual(paginateArray(data, 2, 3), [4, 5, 6]);
  assert.deepEqual(paginateArray(data, 3, 3), [7]); // partial last page
  assert.deepEqual(paginateArray(data, 4, 3), []); // out of bounds page
  assert.deepEqual(paginateArray(data, 0, 3), []); // invalid page 0
  assert.deepEqual(paginateArray(data, -1, 3), []); // negative page
  assert.deepEqual(paginateArray([], 1, 3), []); // empty input
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
