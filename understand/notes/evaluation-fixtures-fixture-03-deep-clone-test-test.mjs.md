# Fixture Visible Test (`evaluation/fixtures/fixture-03-deep-clone/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-03-deep-clone` (Deep cloning with Date, RegExp, and circular references). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { deepClone } from "../src/index.mjs";

test("deepClone clones Date and RegExp correctly", () => {
  const original = { date: new Date("2026-01-01T00:00:00Z"), regex: /hello/gi };
  const cloned = deepClone(original);
  assert.ok(cloned.date instanceof Date);
  assert.equal(cloned.date.getTime(), original.date.getTime());
  assert.ok(cloned.regex instanceof RegExp);
  assert.equal(cloned.regex.source, "hello");
  assert.equal(cloned.regex.flags, "gi");
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
