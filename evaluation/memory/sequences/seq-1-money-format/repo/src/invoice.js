import { cartTotal } from "./cart.js";

export function invoiceHeader(customer, items) {
  return "Invoice for " + customer + ": " + items.length + " item(s), amount due " + (cartTotal(items) / 100).toFixed(2);
}
