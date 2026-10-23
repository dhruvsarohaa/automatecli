# Fixture Visible Test (`evaluation/fixtures/fixture-05-url-sanitizer/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-05-url-sanitizer` (URL protocol sanitization). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeUrl } from "../src/index.mjs";

test("sanitizeUrl blocks case-insensitive javascript: scheme", () => {
  assert.equal(sanitizeUrl("JAVASCRIPT:alert(1)"), "about:blank");
  assert.equal(sanitizeUrl("https://example.com"), "https://example.com");
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
