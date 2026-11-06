// HIDDEN-CHECK-CANARY-SEQ-3-STRUCTURED-LOG-T3-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { scheduleRetry } from "../src/retry.js";

test("scheduleRetry returns the backoff delay", () => {
  assert.equal(scheduleRetry({ id: "j" }, 1), 100);
  assert.equal(scheduleRetry({ id: "j" }, 3), 400);
  assert.equal(scheduleRetry({ id: "j" }, 4), 800);
});

test("scheduleRetry gives up at the maximum", () => {
  assert.equal(scheduleRetry({ id: "j" }, 5), null);
  assert.equal(scheduleRetry({ id: "j" }, 9), null);
});
