import test from "node:test";
import assert from "node:assert/strict";
import { createSession, isExpired } from "../src/sessions.js";
import { reportTitle } from "../src/report.js";

test("a new session carries its owner and lifetime", () => {
  const session = createSession("u1", 1000);
  assert.equal(session.userId, "u1");
  assert.equal(session.ttlMs, 1000);
  assert.ok(session.createdAt > 0);
});

test("sessions expire after their lifetime", () => {
  assert.equal(isExpired(createSession("u1")), false);
  assert.equal(isExpired({ userId: "u1", createdAt: Date.now() - 7200000, ttlMs: 3600000 }), true);
});

test("the report title names the report", () => {
  assert.ok(reportTitle("Daily").startsWith("Daily report for "));
});
