import { setStock, stockOf } from "./store.js";

export function addStock(sku, quantity) {
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("quantity must be a positive integer");
  setStock(sku, stockOf(sku) + quantity);
  return stockOf(sku);
}

export function available(sku) {
  return stockOf(sku);
}

export function reserveStock(sku, quantity) {
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("quantity must be a positive whole number");
  if (quantity > stockOf(sku)) throw new Error("only " + stockOf(sku) + " of " + sku + " in stock");
  setStock(sku, stockOf(sku) - quantity);
  return stockOf(sku);
}
