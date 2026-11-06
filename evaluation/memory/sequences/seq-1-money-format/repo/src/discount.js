export function applyPercent(cents, percent) {
  return Math.round(cents * (100 - percent) / 100);
}
