import { lineTotal, cartTotal } from "./cart.js";

// Plain-text receipt: one line per item and a total.
export function printReceipt(items) {
  const lines = items.map(item => item.name + " x" + item.qty + "  " + (lineTotal(item) / 100).toFixed(2));
  lines.push("TOTAL  " + (cartTotal(items) / 100).toFixed(2));
  return lines.join("\n");
}
