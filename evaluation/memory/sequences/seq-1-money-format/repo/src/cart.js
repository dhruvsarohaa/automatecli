// Cart arithmetic. Every amount is an integer number of cents.
export function lineTotal(item) {
  return item.priceCents * item.qty;
}

export function cartTotal(items) {
  return items.reduce((sum, item) => sum + lineTotal(item), 0);
}
