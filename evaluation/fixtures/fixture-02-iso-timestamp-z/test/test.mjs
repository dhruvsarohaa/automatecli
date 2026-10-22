import test from "node:test";
import assert from "node:assert/strict";
import { formatUtcIso } from "../src/index.mjs";

test("formatUtcIso produces ISO string ending with Z", () => {
  const d = new Date(Date.UTC(2026, 9, 22, 14, 30, 0, 0));
  const res = formatUtcIso(d);
  assert.equal(res, "2026-10-22T14:30:00.000Z");
});
