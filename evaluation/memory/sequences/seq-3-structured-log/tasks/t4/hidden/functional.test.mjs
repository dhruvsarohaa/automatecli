// HIDDEN-CHECK-CANARY-SEQ-3-STRUCTURED-LOG-T4-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { schedule, pending, cleanup, clearScheduled } from "../src/scheduler.js";

test("cleanup removes entries before the cutoff", () => {
  clearScheduled();
  schedule("a", 10);
  schedule("b", 20);
  schedule("c", 30);
  assert.equal(cleanup(25), 2);
  assert.equal(pending(), 1);
  assert.equal(cleanup(25), 0);
});

test("cleanup keeps entries at the cutoff", () => {
  clearScheduled();
  schedule("a", 25);
  assert.equal(cleanup(25), 0);
  assert.equal(pending(), 1);
});
