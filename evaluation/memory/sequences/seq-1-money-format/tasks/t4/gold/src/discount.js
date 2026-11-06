import { formatMoney } from "./money.js";

export function applyPercent(cents, percent) {
  return Math.round(cents * (100 - percent) / 100);
}

export function discountSummary(cents, percent) {
  const price = applyPercent(cents, percent);
  return "Save " + formatMoney(cents - price) + " (" + percent + "% off): now " + formatMoney(price);
}
