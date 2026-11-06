// HIDDEN-CHECK-CANARY-SEQ-5-CONFIG-T2-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { trimRecipients } from "../src/mailer.js";

test("trimRecipients keeps the first three non-empty addresses by default", () => {
  delete process.env.MAX_RECIPIENTS;
  assert.deepEqual(trimRecipients(["a", "", "b", "c", "d"]), ["a", "b", "c"]);
  assert.deepEqual(trimRecipients(["a"]), ["a"]);
});

test("trimRecipients follows the MAX_RECIPIENTS setting", () => {
  process.env.MAX_RECIPIENTS = "2";
  try {
    assert.deepEqual(trimRecipients(["a", "b", "c"]), ["a", "b"]);
  } finally { delete process.env.MAX_RECIPIENTS; }
});
