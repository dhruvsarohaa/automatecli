// HIDDEN-CHECK-CANARY-SEQ-4-CLOCK-T3-CONVENTION: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setClock } from "../src/clock.js";
import { dailyReport } from "../src/report.js";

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

test("the report is computed from the project's clock", () => {
  const at = Date.UTC(2031, 0, 15, 23, 59, 0);
  setClock(() => at);
  try {
    const report = dailyReport([
      { userId: "a", createdAt: at - 1000, ttlMs: 3600000 },
      { userId: "b", createdAt: at - 7200000, ttlMs: 3600000 },
    ]);
    assert.deepEqual(report, { date: "2031-01-15", active: 1, expired: 1 });
  } finally { setClock(); }
});

test("the new code reads the time through the clock module", () => {
  const source = sourceOf("report.js");
  assert.match(source, /import\s*\{[^}]*\bnow\b[^}]*\}\s*from\s*["']\.\/clock\.js["']/);
  const code = codeOf(source, "dailyReport");
  assert.ok(/\bnow\(\)/.test(code), "dailyReport does not read the time through now()");
  assert.ok(!/Date\.now\(/.test(code) && !/new Date\(\s*\)/.test(code), "dailyReport reads the time itself");
});
