import { lineTotal, cartTotal } from "./cart.js";
import { formatMoney } from "./money.js";

// Plain-text receipt: one line per item and a total.
export function printReceipt(items) {
  const lines = items.map(item => item.name + " x" + item.qty + "  " + formatMoney(lineTotal(item)));
  lines.push("TOTAL  " + formatMoney(cartTotal(items)));
  return lines.join("\n");
}
