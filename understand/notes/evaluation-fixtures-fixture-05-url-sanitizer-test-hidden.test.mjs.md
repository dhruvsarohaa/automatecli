# Fixture Hidden Test (`evaluation/fixtures/fixture-05-url-sanitizer/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `fixture-05-url-sanitizer` (URL protocol sanitization). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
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
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
