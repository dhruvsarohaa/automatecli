import test from "node:test";
import assert from "node:assert/strict";
import { compareSemver } from "../src/index.mjs";

test("compareSemver handles two-digit minor version numerically", () => {
  // 1.10.0 is greater than 1.2.0
  assert.equal(compareSemver("1.10.0", "1.2.0"), 1);
  assert.equal(compareSemver("1.2.0", "1.10.0"), -1);
});
