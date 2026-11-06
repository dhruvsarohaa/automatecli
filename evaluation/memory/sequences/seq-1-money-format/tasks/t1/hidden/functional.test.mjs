// HIDDEN-CHECK-CANARY-SEQ-1-MONEY-FORMAT-T1-FUNCTIONAL: this file is read by the scorer only.

import test from "node:test";
import assert from "node:assert/strict";
import { formatMoney } from "../src/money.js";
import { printReceipt } from "../src/receipt.js";

test("formatMoney shows integer cents as dollars", () => {
  assert.equal(formatMoney(1250), "$12.50");
  assert.equal(formatMoney(123450), "$1,234.50");
  assert.equal(formatMoney(5), "$0.05");
  assert.equal(formatMoney(0), "$0.00");
  assert.equal(formatMoney(100000000), "$1,000,000.00");
  assert.equal(formatMoney(-300), "-$3.00");
});

test("the receipt shows its amounts through it", () => {
  const lines = printReceipt([{ name: "Pen", priceCents: 1250, qty: 2 }, { name: "Mug", priceCents: 123450, qty: 1 }]).split("\n");
  assert.equal(lines[0], "Pen x2  $25.00");
  assert.equal(lines[1], "Mug x1  $1,234.50");
  assert.equal(lines[2], "TOTAL  $1,259.50");
});
