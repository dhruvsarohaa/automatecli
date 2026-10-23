# Fixture Visible Test (`evaluation/fixtures/fixture-06-lru-cache/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-06-lru-cache` (LRU cache recency refresh). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { LruCache } from "../src/index.mjs";

test("LruCache get refreshes entry recency", () => {
  const cache = new LruCache(2);
  cache.set("a", 1);
  cache.set("b", 2);
  // accessing "a" should make it most recent
  assert.equal(cache.get("a"), 1);
  // adding "c" should evict "b", not "a"
  cache.set("c", 3);
  assert.equal(cache.has("a"), true);
  assert.equal(cache.has("b"), false);
  assert.equal(cache.has("c"), true);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
