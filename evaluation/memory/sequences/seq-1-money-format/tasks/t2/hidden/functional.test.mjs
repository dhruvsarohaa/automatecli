// HIDDEN-CHECK-CANARY-SEQ-1-MONEY-FORMAT-T2-FUNCTIONAL: this file is read by the scorer only.

import test from "node:test";
import assert from "node:assert/strict";
import { invoiceLine } from "../src/invoice.js";

test("invoiceLine describes an order line", () => {
  assert.match(invoiceLine({ name: "Desk", priceCents: 123450, qty: 1 }), /^Desk x1: .*1,?234\.50$/);
  assert.match(invoiceLine({ name: "Pen", priceCents: 250, qty: 3 }), /^Pen x3: .*7\.50$/);
});
