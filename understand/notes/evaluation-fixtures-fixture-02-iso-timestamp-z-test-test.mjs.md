# Fixture Visible Test (`evaluation/fixtures/fixture-02-iso-timestamp-z/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-02-iso-timestamp-z` (ISO timestamp formatting). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { formatUtcIso } from "../src/index.mjs";

test("formatUtcIso produces ISO string ending with Z", () => {
  const d = new Date(Date.UTC(2026, 9, 22, 14, 30, 0, 0));
  const res = formatUtcIso(d);
  assert.equal(res, "2026-10-22T14:30:00.000Z");
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
