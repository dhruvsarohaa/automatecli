import test from "node:test";
import assert from "node:assert/strict";
import { deepClone } from "../src/index.mjs";

test("deepClone clones Date and RegExp correctly", () => {
  const original = { date: new Date("2026-01-01T00:00:00Z"), regex: /hello/gi };
  const cloned = deepClone(original);
  assert.ok(cloned.date instanceof Date);
  assert.equal(cloned.date.getTime(), original.date.getTime());
  assert.ok(cloned.regex instanceof RegExp);
  assert.equal(cloned.regex.source, "hello");
  assert.equal(cloned.regex.flags, "gi");
});
