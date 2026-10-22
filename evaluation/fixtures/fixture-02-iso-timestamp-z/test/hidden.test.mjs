import test from "node:test";
import assert from "node:assert/strict";
import { formatUtcIso } from "../src/index.mjs";

test("hidden: zero pads single digit months, days, times, and milliseconds in UTC", () => {
  const d1 = new Date(Date.UTC(2026, 0, 5, 3, 4, 7, 9));
  assert.equal(formatUtcIso(d1), "2026-01-05T03:04:07.009Z");

  const d2 = new Date(Date.UTC(1999, 11, 31, 23, 59, 59, 999));
  assert.equal(formatUtcIso(d2), "1999-12-31T23:59:59.999Z");
});
