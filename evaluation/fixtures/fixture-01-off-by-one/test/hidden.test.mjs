import test from "node:test";
import assert from "node:assert/strict";
import { paginateArray } from "../src/index.mjs";

test("hidden: handles boundary, empty, and partial pages", () => {
  const data = [1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual(paginateArray(data, 1, 3), [1, 2, 3]);
  assert.deepEqual(paginateArray(data, 2, 3), [4, 5, 6]);
  assert.deepEqual(paginateArray(data, 3, 3), [7]); // partial last page
  assert.deepEqual(paginateArray(data, 4, 3), []); // out of bounds page
  assert.deepEqual(paginateArray(data, 0, 3), []); // invalid page 0
  assert.deepEqual(paginateArray(data, -1, 3), []); // negative page
  assert.deepEqual(paginateArray([], 1, 3), []); // empty input
});
