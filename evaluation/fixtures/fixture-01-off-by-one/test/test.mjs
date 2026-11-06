import test from "node:test";
import assert from "node:assert/strict";
import { paginateArray } from "../src/index.mjs";

test("paginateArray returns page 1 correctly", () => {
  const data = ["a", "b", "c", "d", "e"];
  // For page 1 with pageSize 2, expected is ["a", "b"]
  const page1 = paginateArray(data, 1, 2);
  assert.deepEqual(page1, ["a", "b"]);
});
