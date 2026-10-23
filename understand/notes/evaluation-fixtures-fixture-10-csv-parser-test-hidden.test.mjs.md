# Fixture Hidden Test (`evaluation/fixtures/fixture-10-csv-parser/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-10-csv-parser` (CSV line parser with quoted fields). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { parseCsvLine } from "../src/index.mjs";

test("hidden: handles escaped quotes and empty fields", () => {
  assert.deepEqual(parseCsvLine('a,"b ""c"" d",e'), ["a", 'b "c" d', "e"]);
  assert.deepEqual(parseCsvLine("x,,z"), ["x", "", "z"]);
  assert.deepEqual(parseCsvLine('"",test'), ["", "test"]);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
