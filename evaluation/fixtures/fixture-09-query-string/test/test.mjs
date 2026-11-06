import test from "node:test";
import assert from "node:assert/strict";
import { parseQueryString } from "../src/index.mjs";

test("parseQueryString decodes plus sign as space and groups duplicate keys", () => {
  const parsed = parseQueryString("?q=hello+world&tag=news&tag=tech");
  assert.equal(parsed.q, "hello world");
  assert.deepEqual(parsed.tag, ["news", "tech"]);
});
