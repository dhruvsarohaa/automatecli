import { cartTotal, lineTotal } from "./cart.js";

export function invoiceHeader(customer, items) {
  return "Invoice for " + customer + ": " + items.length + " item(s), amount due " + (cartTotal(items) / 100).toFixed(2);
}

export function invoiceLine(item) {
  return item.name + " x" + item.qty + ": $" + (lineTotal(item) / 100).toFixed(2);
}
