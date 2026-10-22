import test from "node:test";
import assert from "node:assert/strict";
import { parseCsvLine } from "../src/index.mjs";

test("parseCsvLine handles commas inside quoted fields", () => {
  const line = 'John,"Smith, Jr.",42';
  const fields = parseCsvLine(line);
  assert.deepEqual(fields, ["John", "Smith, Jr.", "42"]);
});
