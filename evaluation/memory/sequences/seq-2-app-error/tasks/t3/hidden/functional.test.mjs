// HIDDEN-CHECK-CANARY-SEQ-2-APP-ERROR-T3-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { resetStore } from "../src/store.js";
import { addStock, available, reserveStock } from "../src/inventory.js";

test("reserveStock takes units out and returns the remainder", () => {
  resetStore();
  addStock("pen", 5);
  assert.equal(reserveStock("pen", 2), 3);
  assert.equal(available("pen"), 3);
});

test("reserveStock refuses bad quantities and leaves stock alone", () => {
  resetStore();
  addStock("pen", 5);
  for (const bad of [0, -1, 1.5, "2", 6]) assert.throws(() => reserveStock("pen", bad), undefined, String(bad));
  assert.equal(available("pen"), 5);
});
