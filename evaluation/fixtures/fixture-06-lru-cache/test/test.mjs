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
