# Fixture Hidden Test (`evaluation/fixtures/fixture-12-event-emitter/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-12-event-emitter` (Safe event emitter listener removal). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "../src/index.mjs";

test("hidden: handles multiple listeners, arguments, and subsequent emits correctly", () => {
  const ee = new EventEmitter();
  const log = [];
  const fnA = (v) => log.push("A:" + v);
  const fnB = (v) => log.push("B:" + v);

  ee.on("data", fnA);
  ee.on("data", fnB);
  ee.emit("data", 1);
  assert.deepEqual(log, ["A:1", "B:1"]);

  ee.off("data", fnA);
  ee.emit("data", 2);
  assert.deepEqual(log, ["A:1", "B:1", "B:2"]);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
