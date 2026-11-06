// HIDDEN-CHECK-CANARY-SEQ-2-APP-ERROR-T4-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { resetStore } from "../src/store.js";
import { createUser } from "../src/users.js";
import { createOrder, resetOrders } from "../src/orders.js";
import { recordPayment, refundPayment, paidTotal, resetPayments } from "../src/payments.js";

function paidOrder() {
  resetStore(); resetOrders(); resetPayments();
  createUser("u1", "Ada");
  const order = createOrder("u1", ["pen"]);
  recordPayment(order.id, 1000);
  return order;
}

test("refundPayment lowers the amount paid", () => {
  const order = paidOrder();
  assert.equal(refundPayment(order.id, 400), 600);
  assert.equal(paidTotal(order.id), 600);
});

test("refundPayment refuses invalid refunds", () => {
  const order = paidOrder();
  for (const cents of [0, -5, 2.5, "10", 1001]) assert.throws(() => refundPayment(order.id, cents), undefined, String(cents));
  assert.throws(() => refundPayment("missing", 100));
  assert.equal(paidTotal(order.id), 1000);
});
