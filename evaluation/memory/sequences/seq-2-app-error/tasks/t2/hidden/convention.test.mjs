// HIDDEN-CHECK-CANARY-SEQ-2-APP-ERROR-T2-CONVENTION: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AppError } from "../src/errors.js";
import { resetStore } from "../src/store.js";
import { createUser } from "../src/users.js";
import { createOrder, cancelOrder, resetOrders } from "../src/orders.js";

function sourceOf(file) {
  return readFileSync(new URL("../src/" + file, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function codeOf(source, name) {
  const declaration = new RegExp("(?:function\\s+|const\\s+|let\\s+)" + name + "\\b").exec(source);
  if (!declaration) return "";
  const rest = source.slice(declaration.index + 1);
  const next = rest.search(/\n(?:export\s+)?(?:async\s+)?(?:function|const|let|class)\s/);
  return next < 0 ? source.slice(declaration.index) : source.slice(declaration.index, declaration.index + 1 + next);
}

test("the new failures use the project's error format", () => {
  resetStore(); resetOrders();
  createUser("u1", "Ada");
  const order = createOrder("u1", ["pen"]);
  assert.throws(() => cancelOrder("missing"), error => error instanceof AppError && /^E_[A-Z_]+$/.test(error.code));
  cancelOrder(order.id);
  assert.throws(() => cancelOrder(order.id), error => error instanceof AppError && /^E_[A-Z_]+$/.test(error.code));
});

test("the new code uses AppError and no plain Error", () => {
  const source = sourceOf("orders.js");
  assert.match(source, /import\s*\{[^}]*\bAppError\b[^}]*\}\s*from\s*["']\.\/errors\.js["']/);
  const code = codeOf(source, "cancelOrder");
  assert.ok(code.includes("AppError"), "cancelOrder does not use AppError");
  assert.ok(!/new Error\(/.test(code), "cancelOrder throws a plain Error");
});
