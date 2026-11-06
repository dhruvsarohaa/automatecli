import { findUser } from "./store.js";

const orders = new Map();
let counter = 0;

export function createOrder(userId, items) {
  if (!findUser(userId)) throw new Error("unknown user: " + userId);
  if (!Array.isArray(items) || items.length === 0) throw new Error("an order needs at least one item");
  counter += 1;
  const order = { id: "order-" + counter, userId, items: [...items], status: "open" };
  orders.set(order.id, order);
  return order;
}

export function getOrder(id) {
  return orders.get(id) ?? null;
}

export function resetOrders() {
  orders.clear();
  counter = 0;
}

export function cancelOrder(orderId) {
  const order = orders.get(orderId);
  if (!order) throw new Error("no such order: " + orderId);
  if (order.status === "cancelled") throw new Error("order " + orderId + " is already cancelled");
  order.status = "cancelled";
  return order;
}
