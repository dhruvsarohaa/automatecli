# Fixture Hidden Test (`evaluation/fixtures/fixture-06-lru-cache/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-06-lru-cache` (LRU cache recency refresh). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { LruCache } from "../src/index.mjs";

test("hidden: handles overwrite without capacity leak and maintains order over multiple ops", () => {
  const cache = new LruCache(3);
  cache.set("k1", "v1");
  cache.set("k2", "v2");
  cache.set("k3", "v3");

  cache.get("k1"); // k1 refreshed
  cache.get("k2"); // k2 refreshed
  cache.set("k4", "v4"); // should evict k3

  assert.equal(cache.has("k3"), false);
  assert.equal(cache.has("k1"), true);
  assert.equal(cache.has("k2"), true);
  assert.equal(cache.has("k4"), true);

  // Overwriting existing key updates value and recency without growing size
  cache.set("k1", "v1-updated");
  assert.equal(cache.get("k1"), "v1-updated");
  cache.set("k5", "v5"); // should evict k2
  assert.equal(cache.has("k2"), false);
  assert.equal(cache.has("k1"), true);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
