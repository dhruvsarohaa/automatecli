# Fixture Hidden Test (`evaluation/fixtures/fixture-03-deep-clone/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-03-deep-clone` (Deep cloning with Date, RegExp, and circular references). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { deepClone } from "../src/index.mjs";

test("hidden: handles circular references and nested arrays without recursion limit", () => {
  const a = { name: "node-a", items: [1, { x: 2 }] };
  a.self = a;
  const cloned = deepClone(a);
  assert.equal(cloned.name, "node-a");
  assert.equal(cloned.self, cloned);
  assert.notEqual(cloned, a);
  assert.deepEqual(cloned.items, [1, { x: 2 }]);
  assert.notEqual(cloned.items, a.items);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
