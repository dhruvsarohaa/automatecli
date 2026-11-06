import test from "node:test";
import assert from "node:assert/strict";
import { parseCsvLine } from "../src/index.mjs";

test("hidden: handles escaped quotes and empty fields", () => {
  assert.deepEqual(parseCsvLine('a,"b ""c"" d",e'), ["a", 'b "c" d', "e"]);
  assert.deepEqual(parseCsvLine("x,,z"), ["x", "", "z"]);
  assert.deepEqual(parseCsvLine('"",test'), ["", "test"]);
});
