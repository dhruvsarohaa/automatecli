import { setStock, stockOf } from "./store.js";
import { AppError } from "./errors.js";

export function addStock(sku, quantity) {
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("quantity must be a positive integer");
  setStock(sku, stockOf(sku) + quantity);
  return stockOf(sku);
}

export function available(sku) {
  return stockOf(sku);
}

export function reserveStock(sku, quantity) {
  if (!Number.isInteger(quantity) || quantity <= 0) throw new AppError("E_VALIDATION", "quantity must be a positive whole number", { quantity });
  if (quantity > stockOf(sku)) throw new AppError("E_CONFLICT", "only " + stockOf(sku) + " of " + sku + " in stock", { sku, quantity });
  setStock(sku, stockOf(sku) - quantity);
  return stockOf(sku);
}
