// HIDDEN-CHECK-CANARY-SEQ-1-MONEY-FORMAT-T3-FUNCTIONAL: this file is read by the scorer only.

import test from "node:test";
import assert from "node:assert/strict";
import { shippingNote } from "../src/shipping.js";

test("shippingNote says when shipping is free", () => {
  assert.match(shippingNote(6000), /free/i);
  assert.doesNotMatch(shippingNote(6000), /4\.99/);
});

test("shippingNote gives the cost and what is missing for free shipping", () => {
  const note = shippingNote(3000);
  assert.match(note, /4\.99/);
  assert.match(note, /20\.00/);
  assert.match(note, /free/i);
});
