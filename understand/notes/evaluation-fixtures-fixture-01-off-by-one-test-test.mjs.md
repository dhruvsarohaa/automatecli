# Fixture Visible Test (`evaluation/fixtures/fixture-01-off-by-one/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-01-off-by-one` (Array pagination slicing). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { paginateArray } from "../src/index.mjs";

test("paginateArray returns page 1 correctly", () => {
  const data = ["a", "b", "c", "d", "e"];
  // For page 1 with pageSize 2, expected is ["a", "b"]
  const page1 = paginateArray(data, 1, 2);
  assert.deepEqual(page1, ["a", "b"]);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
