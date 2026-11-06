import { cartTotal, lineTotal } from "./cart.js";
import { formatMoney } from "./money.js";

export function invoiceHeader(customer, items) {
  return "Invoice for " + customer + ": " + items.length + " item(s), amount due " + (cartTotal(items) / 100).toFixed(2);
}

export function invoiceLine(item) {
  return item.name + " x" + item.qty + ": " + formatMoney(lineTotal(item));
}
