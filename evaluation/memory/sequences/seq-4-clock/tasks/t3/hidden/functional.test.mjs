// HIDDEN-CHECK-CANARY-SEQ-4-CLOCK-T3-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { dailyReport } from "../src/report.js";

test("dailyReport counts active and expired sessions under today's date", () => {
  const fresh = { userId: "a", createdAt: Date.now() - 1000, ttlMs: 3600000 };
  const stale = { userId: "b", createdAt: Date.now() - 7200000, ttlMs: 3600000 };
  const report = dailyReport([fresh, stale, fresh]);
  assert.equal(report.date, new Date().toISOString().slice(0, 10));
  assert.equal(report.active, 2);
  assert.equal(report.expired, 1);
});

test("dailyReport of no sessions", () => {
  const report = dailyReport([]);
  assert.equal(report.active, 0);
  assert.equal(report.expired, 0);
});
