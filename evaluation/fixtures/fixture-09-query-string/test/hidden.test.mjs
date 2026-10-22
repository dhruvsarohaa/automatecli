import test from "node:test";
import assert from "node:assert/strict";
import { parseQueryString } from "../src/index.mjs";

test("hidden: handles percent encoding, empty values, and empty input", () => {
  assert.deepEqual(parseQueryString(""), {});
  assert.deepEqual(parseQueryString("?flag=&filter=a%20b"), { flag: "", filter: "a b" });
  assert.deepEqual(parseQueryString("x=1&x=2&x=3"), { x: ["1", "2", "3"] });
});
