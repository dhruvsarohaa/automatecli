export function applyPercent(cents, percent) {
  return Math.round(cents * (100 - percent) / 100);
}

export function discountSummary(cents, percent) {
  const price = applyPercent(cents, percent);
  return "Save $" + ((cents - price) / 100).toFixed(2) + " (" + percent + "% off): now $" + (price / 100).toFixed(2);
}
