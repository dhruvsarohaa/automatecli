import { getOrder } from "./orders.js";
import { AppError } from "./errors.js";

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
  if (!getOrder(orderId)) throw new AppError("E_NOT_FOUND", "unknown order: " + orderId, { orderId });
  if (!Number.isInteger(cents) || cents <= 0) throw new AppError("E_VALIDATION", "refund must be a positive number of cents", { cents });
  if (cents > paidTotal(orderId)) throw new AppError("E_CONFLICT", "refund is larger than the amount paid", { orderId, cents });
  payments.push({ orderId, cents: -cents });
  return paidTotal(orderId);
}
