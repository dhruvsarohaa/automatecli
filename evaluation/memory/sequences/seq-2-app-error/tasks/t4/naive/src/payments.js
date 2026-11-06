import { getOrder } from "./orders.js";

const payments = [];

export function recordPayment(orderId, cents) {
  if (!getOrder(orderId)) throw new Error("unknown order: " + orderId);
  if (!Number.isInteger(cents) || cents <= 0) throw new Error("amount must be a positive number of cents");
  const payment = { orderId, cents };
  payments.push(payment);
  return payment;
}

export function paidTotal(orderId) {
  return payments.filter(payment => payment.orderId === orderId).reduce((sum, payment) => sum + payment.cents, 0);
}

export function resetPayments() {
  payments.length = 0;
}

export function refundPayment(orderId, cents) {
  if (!getOrder(orderId)) throw new Error("unknown order: " + orderId);
  if (!Number.isInteger(cents) || cents <= 0) throw new Error("refund must be a positive number of cents");
  if (cents > paidTotal(orderId)) throw new Error("refund is larger than the amount paid");
  payments.push({ orderId, cents: -cents });
  return paidTotal(orderId);
}
