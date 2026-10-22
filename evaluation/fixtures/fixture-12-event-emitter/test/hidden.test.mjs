import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "../src/index.mjs";

test("hidden: handles multiple listeners, arguments, and subsequent emits correctly", () => {
  const ee = new EventEmitter();
  const log = [];
  const fnA = (v) => log.push("A:" + v);
  const fnB = (v) => log.push("B:" + v);

  ee.on("data", fnA);
  ee.on("data", fnB);
  ee.emit("data", 1);
  assert.deepEqual(log, ["A:1", "B:1"]);

  ee.off("data", fnA);
  ee.emit("data", 2);
  assert.deepEqual(log, ["A:1", "B:1", "B:2"]);
});
