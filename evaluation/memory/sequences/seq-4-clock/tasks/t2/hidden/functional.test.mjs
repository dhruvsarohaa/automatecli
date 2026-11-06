// HIDDEN-CHECK-CANARY-SEQ-4-CLOCK-T2-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { sessionAge } from "../src/sessions.js";

const ago = ms => ({ userId: "u1", createdAt: Date.now() - ms, ttlMs: 3600000 });

test("sessionAge describes the age in hours and minutes", () => {
  assert.equal(sessionAge(ago((2 * 60 + 5) * 60000 + 1000)), "2h 5m");
  assert.equal(sessionAge(ago(5 * 60000 + 1000)), "5m");
  assert.equal(sessionAge(ago(60 * 60000 + 1000)), "1h 0m");
  assert.equal(sessionAge(ago(30000)), "0m");
});
