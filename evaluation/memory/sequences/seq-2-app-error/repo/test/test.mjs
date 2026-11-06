import test from "node:test";
import assert from "node:assert/strict";
import { resetStore } from "../src/store.js";
import { createUser, deactivateUser } from "../src/users.js";
import { createOrder, getOrder, resetOrders } from "../src/orders.js";
import { addStock, available } from "../src/inventory.js";
import { recordPayment, paidTotal, resetPayments } from "../src/payments.js";

test.beforeEach(() => { resetStore(); resetOrders(); resetPayments(); });

test("users can be created and deactivated", () => {
  assert.equal(createUser("u1", "Ada").active, true);
  assert.equal(deactivateUser("u1").active, false);
  assert.throws(() => createUser("u1", "Ada"));
  assert.throws(() => deactivateUser("nobody"));
});

test("orders belong to known users", () => {
  createUser("u1", "Ada");
  const order = createOrder("u1", ["pen"]);
  assert.equal(getOrder(order.id).status, "open");
  assert.throws(() => createOrder("nobody", ["pen"]));
  assert.throws(() => createOrder("u1", []));
});

test("stock is added in whole units", () => {
  assert.equal(addStock("pen", 5), 5);
  assert.equal(available("pen"), 5);
  assert.throws(() => addStock("pen", 0));
});

test("payments add up per order", () => {
  createUser("u1", "Ada");
  const order = createOrder("u1", ["pen"]);
  recordPayment(order.id, 300);
  recordPayment(order.id, 200);
  assert.equal(paidTotal(order.id), 500);
  assert.throws(() => recordPayment("missing", 100));
});
