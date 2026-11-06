// HIDDEN-CHECK-CANARY-SEQ-1-MONEY-FORMAT-T4-FUNCTIONAL: this file is read by the scorer only.

import test from "node:test";
import assert from "node:assert/strict";
import { discountSummary } from "../src/discount.js";

test("discountSummary states the saving, the percentage and the new price", () => {
  const sentence = discountSummary(123450, 10);
  assert.match(sentence, /123\.45/);
  assert.match(sentence, /10\s*%/);
  assert.match(sentence, /1,?111\.05/);
});
