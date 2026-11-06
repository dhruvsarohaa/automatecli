import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "../src/index.mjs";

test("EventEmitter does not skip listeners when one unregisters itself during emit", () => {
  const ee = new EventEmitter();
  const called = [];
  const listener1 = () => {
    called.push("l1");
    ee.off("test", listener1);
  };
  const listener2 = () => {
    called.push("l2");
  };

  ee.on("test", listener1);
  ee.on("test", listener2);

  ee.emit("test");
  assert.deepEqual(called, ["l1", "l2"]);
});
