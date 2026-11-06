# Fixture Hidden Test (`evaluation/fixtures/fixture-09-query-string/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-09-query-string` (URL query string parser). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { parseQueryString } from "../src/index.mjs";

test("hidden: handles percent encoding, empty values, and empty input", () => {
  assert.deepEqual(parseQueryString(""), {});
  assert.deepEqual(parseQueryString("?flag=&filter=a%20b"), { flag: "", filter: "a b" });
  assert.deepEqual(parseQueryString("x=1&x=2&x=3"), { x: ["1", "2", "3"] });
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
