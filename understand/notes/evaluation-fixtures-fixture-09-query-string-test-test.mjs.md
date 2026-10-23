# Fixture Visible Test (`evaluation/fixtures/fixture-09-query-string/test/test.mjs`)

## Purpose
Visible baseline test suite for `fixture-09-query-string` (URL query string parser). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { parseQueryString } from "../src/index.mjs";

test("parseQueryString decodes plus sign as space and groups duplicate keys", () => {
  const parsed = parseQueryString("?q=hello+world&tag=news&tag=tech");
  assert.equal(parsed.q, "hello world");
  assert.deepEqual(parsed.tag, ["news", "tech"]);
});
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
