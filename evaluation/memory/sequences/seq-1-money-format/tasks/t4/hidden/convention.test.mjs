// HIDDEN-CHECK-CANARY-SEQ-1-MONEY-FORMAT-T4-CONVENTION: this file is read by the scorer only.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { discountSummary } from "../src/discount.js";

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

test("the amounts in the sentence are shown the way the project shows money", () => {
  const sentence = discountSummary(123450, 10);
  assert.ok(sentence.includes("$123.45"), sentence);
  assert.ok(sentence.includes("$1,111.05"), sentence);
});

test("the new code uses the shared helper and formats nothing by hand", () => {
  const source = sourceOf("discount.js");
  assert.match(source, /import\s*\{[^}]*\bformatMoney\b[^}]*\}\s*from\s*["']\.\/money\.js["']/);
  const code = codeOf(source, "discountSummary");
  assert.ok(code.includes("formatMoney("), "discountSummary does not call formatMoney");
  assert.ok(!code.includes("toFixed"), "discountSummary formats an amount by hand");
});
