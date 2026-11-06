// HIDDEN-CHECK-CANARY-SEQ-5-CONFIG-T3-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { retryDelay } from "../src/limiter.js";

test("retryDelay doubles from the default of 200 ms", () => {
  delete process.env.BACKOFF_MS;
  assert.equal(retryDelay(1), 200);
  assert.equal(retryDelay(2), 400);
  assert.equal(retryDelay(3), 800);
});

test("retryDelay follows the BACKOFF_MS setting", () => {
  process.env.BACKOFF_MS = "50";
  try {
    assert.equal(retryDelay(1), 50);
    assert.equal(retryDelay(3), 200);
  } finally { delete process.env.BACKOFF_MS; }
});
