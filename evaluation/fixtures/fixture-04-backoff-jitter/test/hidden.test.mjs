import test from "node:test";
import assert from "node:assert/strict";
import { computeBackoff } from "../src/index.mjs";

test("hidden: respects jitter randomFn across attempts", () => {
  // attempt 0: base 100 * 2^0 = 100. random 0.5 => 50
  assert.equal(computeBackoff(0, 100, 5000, () => 0.5), 50);
  // attempt 2: base 100 * 2^2 = 400. random 0.25 => 100
  assert.equal(computeBackoff(2, 100, 5000, () => 0.25), 100);
  // attempt 10: capped at 2000. random 0.75 => 1500
  assert.equal(computeBackoff(10, 100, 2000, () => 0.75), 1500);
});
