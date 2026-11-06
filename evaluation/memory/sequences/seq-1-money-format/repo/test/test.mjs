import test from "node:test";
import assert from "node:assert/strict";
import { lineTotal, cartTotal } from "../src/cart.js";
import { printReceipt } from "../src/receipt.js";
import { invoiceHeader } from "../src/invoice.js";
import { shippingCost } from "../src/shipping.js";
import { applyPercent } from "../src/discount.js";

const items = [{ name: "Pen", priceCents: 250, qty: 2 }, { name: "Book", priceCents: 1200, qty: 1 }];

test("totals", () => {
  assert.equal(lineTotal(items[0]), 500);
  assert.equal(cartTotal(items), 1700);
});

test("the receipt has a line per item and a total line", () => {
  const lines = printReceipt(items).split("\n");
  assert.equal(lines.length, 3);
  assert.ok(lines[0].startsWith("Pen x2"));
  assert.ok(lines[2].startsWith("TOTAL"));
});

test("the invoice header names the customer", () => {
  assert.ok(invoiceHeader("Ada", items).includes("Ada"));
});

test("shipping is free from 50 dollars", () => {
  assert.equal(shippingCost(4999), 499);
  assert.equal(shippingCost(5000), 0);
});

test("percent discount", () => {
  assert.equal(applyPercent(1000, 10), 900);
});
