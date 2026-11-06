import test from "node:test";
import assert from "node:assert/strict";
import { enqueue, dequeue, size, clearQueue } from "../src/queue.js";
import { runNext } from "../src/worker.js";
import { backoffMs, shouldRetry } from "../src/retry.js";
import { schedule, due, pending, clearScheduled } from "../src/scheduler.js";

test("the queue is first in, first out", () => {
  clearQueue();
  enqueue({ id: "a" });
  enqueue({ id: "b" });
  assert.equal(size(), 2);
  assert.equal(dequeue().id, "a");
  assert.equal(dequeue().id, "b");
  assert.equal(dequeue(), null);
});

test("the worker runs the handler for the job type", () => {
  clearQueue();
  const seen = [];
  enqueue({ id: "j1", type: "ok" });
  assert.equal(runNext({ ok: job => seen.push(job.id) }), true);
  assert.deepEqual(seen, ["j1"]);
  assert.equal(runNext({}), false);
});

test("backoff doubles and is capped", () => {
  assert.equal(backoffMs(1), 100);
  assert.equal(backoffMs(3), 400);
  assert.equal(backoffMs(20), 5000);
  assert.equal(shouldRetry(2), true);
  assert.equal(shouldRetry(5), false);
});

test("scheduled jobs become due", () => {
  clearScheduled();
  schedule("a", 10);
  schedule("b", 20);
  assert.deepEqual(due(15), ["a"]);
  assert.equal(pending(), 2);
});
