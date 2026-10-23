# Fixture Visible Test (`evaluation/fixtures/fixture-12-event-emitter/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-12-event-emitter` (Safe event emitter listener removal). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "../src/index.mjs";

test("EventEmitter does not skip listeners when one unregisters itself during emit", () => {
  const ee = new EventEmitter();
  const called = [];
  const listener1 = () => {
    called.push("l1");
    ee.off("test", listener1);
  };
  const listener2 = () => {
    called.push("l2");
  };

  ee.on("test", listener1);
  ee.on("test", listener2);

  ee.emit("test");
  assert.deepEqual(called, ["l1", "l2"]);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
