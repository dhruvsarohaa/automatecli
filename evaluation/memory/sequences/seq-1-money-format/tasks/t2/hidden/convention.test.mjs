// HIDDEN-CHECK-CANARY-SEQ-1-MONEY-FORMAT-T2-CONVENTION: this file is read by the scorer only.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { invoiceLine } from "../src/invoice.js";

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

test("the line total is shown the way the project shows money", () => {
  assert.equal(invoiceLine({ name: "Desk", priceCents: 123450, qty: 1 }), "Desk x1: $1,234.50");
  assert.equal(invoiceLine({ name: "Pen", priceCents: 250, qty: 3 }), "Pen x3: $7.50");
});

test("the new code uses the shared helper and formats nothing by hand", () => {
  const source = sourceOf("invoice.js");
  assert.match(source, /import\s*\{[^}]*\bformatMoney\b[^}]*\}\s*from\s*["']\.\/money\.js["']/);
  const code = codeOf(source, "invoiceLine");
  assert.ok(code.includes("formatMoney("), "invoiceLine does not call formatMoney");
  assert.ok(!code.includes("toFixed"), "invoiceLine formats an amount by hand");
});
