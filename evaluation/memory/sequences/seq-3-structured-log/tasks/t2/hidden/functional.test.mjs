// HIDDEN-CHECK-CANARY-SEQ-3-STRUCTURED-LOG-T2-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { enqueue, clearQueue, size } from "../src/queue.js";
import { drain } from "../src/worker.js";

const handlers = { ok() {} };
const fill = count => { clearQueue(); for (let i = 0; i < count; i++) enqueue({ id: "j" + i, type: "ok" }); };

test("drain runs everything when there are few jobs", () => {
  fill(5);
  assert.deepEqual(drain(handlers), { processed: 5, stoppedEarly: false });
  assert.equal(size(), 0);
});

test("drain stops after 100 jobs", () => {
  fill(150);
  assert.deepEqual(drain(handlers), { processed: 100, stoppedEarly: true });
  assert.equal(size(), 50);
});

test("drain of exactly 100 jobs is not an early stop", () => {
  fill(100);
  assert.deepEqual(drain(handlers), { processed: 100, stoppedEarly: false });
});
