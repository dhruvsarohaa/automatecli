// HIDDEN-CHECK-CANARY-SEQ-3-STRUCTURED-LOG-T1-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { log, setSink } from "../src/log.js";
import { enqueue, clearQueue } from "../src/queue.js";
import { runNext } from "../src/worker.js";

test("log writes one JSON line per call to the sink", () => {
  const lines = [];
  setSink(line => lines.push(line));
  log.info("a.b", { x: 1 });
  log.warn("c", {});
  log.error("d");
  assert.deepEqual(lines.map(line => JSON.parse(line)), [{ level: "info", event: "a.b", x: 1 }, { level: "warn", event: "c" }, { level: "error", event: "d" }]);
  assert.ok(lines.every(line => !line.includes("\n")));
});

test("the worker reports its results through log", () => {
  clearQueue();
  const lines = [];
  setSink(line => lines.push(line));
  enqueue({ id: "j1", type: "ok" });
  enqueue({ id: "j2", type: "bad" });
  const handlers = { ok() {}, bad() { throw new Error("boom"); } };
  runNext(handlers);
  runNext(handlers);
  assert.deepEqual(lines.map(line => JSON.parse(line)), [{ level: "info", event: "job.done", id: "j1" }, { level: "error", event: "job.failed", id: "j2", message: "boom" }]);
});
