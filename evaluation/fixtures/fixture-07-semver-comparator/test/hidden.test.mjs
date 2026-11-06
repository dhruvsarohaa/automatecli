import test from "node:test";
import assert from "node:assert/strict";
import { compareSemver } from "../src/index.mjs";

test("hidden: compares major, minor, patch, equality, and prereleases", () => {
  assert.equal(compareSemver("2.0.0", "1.99.99"), 1);
  assert.equal(compareSemver("1.2.3", "1.2.3"), 0);
  assert.equal(compareSemver("1.2.4", "1.2.3"), 1);
  assert.equal(compareSemver("1.0.0", "1.0.0-alpha"), 1);
  assert.equal(compareSemver("1.0.0-alpha", "1.0.0"), -1);
  assert.equal(compareSemver("1.0.0-alpha", "1.0.0-beta"), -1);
});
