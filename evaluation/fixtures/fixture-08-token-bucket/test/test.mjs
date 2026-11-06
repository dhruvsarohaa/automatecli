import test from "node:test";
import assert from "node:assert/strict";
import { TokenBucket } from "../src/index.mjs";

test("TokenBucket refills tokens over time", () => {
  const bucket = new TokenBucket(10, 5); // 5 tokens per second
  bucket.lastRefill = 1000;
  bucket.tokens = 0; // depleted
  // 1 second later (2000ms), 5 tokens should be replenished
  const allowed = bucket.consume(5, 2000);
  assert.equal(allowed, true);
});
