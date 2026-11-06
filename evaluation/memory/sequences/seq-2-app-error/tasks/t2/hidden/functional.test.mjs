// HIDDEN-CHECK-CANARY-SEQ-2-APP-ERROR-T2-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { resetStore } from "../src/store.js";
import { createUser } from "../src/users.js";
import { createOrder, getOrder, cancelOrder, resetOrders } from "../src/orders.js";

test("cancelOrder cancels an open order", () => {
  resetStore(); resetOrders();
  createUser("u1", "Ada");
  const order = createOrder("u1", ["pen"]);
  assert.equal(cancelOrder(order.id).status, "cancelled");
  assert.equal(getOrder(order.id).status, "cancelled");
});

test("cancelOrder fails for unknown and already cancelled orders", () => {
  resetStore(); resetOrders();
  createUser("u1", "Ada");
  const order = createOrder("u1", ["pen"]);
  assert.throws(() => cancelOrder("missing"));
  cancelOrder(order.id);
  assert.throws(() => cancelOrder(order.id));
});
