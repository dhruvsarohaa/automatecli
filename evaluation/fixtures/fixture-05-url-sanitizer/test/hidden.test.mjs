import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeUrl } from "../src/index.mjs";

test("hidden: blocks case variations, tabs/spaces, and allows safe relative paths", () => {
  assert.equal(sanitizeUrl("  JAVASCRIPT:alert(1)"), "about:blank");
  assert.equal(sanitizeUrl("java\tscript:alert(1)"), "about:blank");
  assert.equal(sanitizeUrl("data:text/html;base64,PHNjcmlwdD4="), "about:blank");
  assert.equal(sanitizeUrl("vbscript:msgbox(1)"), "about:blank");
  assert.equal(sanitizeUrl("/dashboard/overview"), "/dashboard/overview");
  assert.equal(sanitizeUrl("mailto:user@example.com"), "mailto:user@example.com");
});
