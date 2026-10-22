import test from "node:test";
import assert from "node:assert/strict";
import { computeBackoff } from "../src/index.mjs";

test("computeBackoff caps delay at maxDelay", () => {
  // At attempt 10, 100 * 2^10 = 102400 > maxDelay 5000
  // With randomFn returning 1.0, it should be capped at 5000
  const delay = computeBackoff(10, 100, 5000, () => 1.0);
  assert.equal(delay, 5000);
});
