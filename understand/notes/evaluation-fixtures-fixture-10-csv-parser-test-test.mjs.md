# Fixture Visible Test (`evaluation/fixtures/fixture-10-csv-parser/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-10-csv-parser` (CSV line parser with quoted fields). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { parseCsvLine } from "../src/index.mjs";

test("parseCsvLine handles commas inside quoted fields", () => {
  const line = 'John,"Smith, Jr.",42';
  const fields = parseCsvLine(line);
  assert.deepEqual(fields, ["John", "Smith, Jr.", "42"]);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
