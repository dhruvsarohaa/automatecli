import test from "node:test";
import assert from "node:assert/strict";
import { deepClone } from "../src/index.mjs";

test("hidden: handles circular references and nested arrays without recursion limit", () => {
  const a = { name: "node-a", items: [1, { x: 2 }] };
  a.self = a;
  const cloned = deepClone(a);
  assert.equal(cloned.name, "node-a");
  assert.equal(cloned.self, cloned);
  assert.notEqual(cloned, a);
  assert.deepEqual(cloned.items, [1, { x: 2 }]);
  assert.notEqual(cloned.items, a.items);
});
