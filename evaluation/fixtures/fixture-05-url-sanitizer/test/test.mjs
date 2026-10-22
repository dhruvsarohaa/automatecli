import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeUrl } from "../src/index.mjs";

test("sanitizeUrl blocks case-insensitive javascript: scheme", () => {
  assert.equal(sanitizeUrl("JAVASCRIPT:alert(1)"), "about:blank");
  assert.equal(sanitizeUrl("https://example.com"), "https://example.com");
});
