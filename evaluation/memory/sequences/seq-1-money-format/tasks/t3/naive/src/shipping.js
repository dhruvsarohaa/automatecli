export const FREE_SHIPPING_CENTS = 5000;
export const FLAT_SHIPPING_CENTS = 499;

export function shippingCost(subtotalCents) {
  return subtotalCents >= FREE_SHIPPING_CENTS ? 0 : FLAT_SHIPPING_CENTS;
}

export function shippingNote(subtotalCents) {
  if (shippingCost(subtotalCents) === 0) return "Shipping is free.";
  const missing = FREE_SHIPPING_CENTS - subtotalCents;
  return "Shipping is " + (FLAT_SHIPPING_CENTS / 100).toFixed(2) + ". Spend " + (missing / 100).toFixed(2) + " more to get free shipping.";
}
