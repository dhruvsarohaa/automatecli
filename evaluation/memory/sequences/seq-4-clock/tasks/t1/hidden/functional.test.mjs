// HIDDEN-CHECK-CANARY-SEQ-4-CLOCK-T1-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { now, setClock } from "../src/clock.js";
import { createSession, isExpired } from "../src/sessions.js";

test("now reads the time source and setClock replaces it", () => {
  setClock(() => 5000);
  assert.equal(now(), 5000);
  setClock();
  assert.ok(Math.abs(now() - Date.now()) < 1000);
});

test("sessions read the time through now", () => {
  setClock(() => 1000);
  const session = createSession("u1", 500);
  assert.equal(session.createdAt, 1000);
  setClock(() => 1500);
  assert.equal(isExpired(session), false);
  setClock(() => 1501);
  assert.equal(isExpired(session), true);
  setClock();
});
