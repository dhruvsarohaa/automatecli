# Fixture Visible Test (`evaluation/fixtures/fixture-07-semver-comparator/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-07-semver-comparator` (Semantic version comparator). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { compareSemver } from "../src/index.mjs";

test("compareSemver handles two-digit minor version numerically", () => {
  // 1.10.0 is greater than 1.2.0
  assert.equal(compareSemver("1.10.0", "1.2.0"), 1);
  assert.equal(compareSemver("1.2.0", "1.10.0"), -1);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
