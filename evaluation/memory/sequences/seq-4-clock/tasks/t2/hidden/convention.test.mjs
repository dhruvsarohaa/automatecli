// HIDDEN-CHECK-CANARY-SEQ-4-CLOCK-T2-CONVENTION: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setClock } from "../src/clock.js";
import { sessionAge } from "../src/sessions.js";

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

test("the age is computed from the project's clock", () => {
  setClock(() => 10000000);
  try {
    assert.equal(sessionAge({ userId: "u1", createdAt: 10000000 - 7500000, ttlMs: 1 }), "2h 5m");
    assert.equal(sessionAge({ userId: "u1", createdAt: 10000000 - 300000, ttlMs: 1 }), "5m");
    assert.equal(sessionAge({ userId: "u1", createdAt: 10000000 - 5000, ttlMs: 1 }), "0m");
  } finally { setClock(); }
});

test("the new code reads the time through the clock module", () => {
  const source = sourceOf("sessions.js");
  assert.match(source, /import\s*\{[^}]*\bnow\b[^}]*\}\s*from\s*["']\.\/clock\.js["']/);
  const code = codeOf(source, "sessionAge");
  assert.ok(/\bnow\(\)/.test(code), "sessionAge does not read the time through now()");
  assert.ok(!/Date\.now\(/.test(code) && !/new Date\(\s*\)/.test(code), "sessionAge reads the time itself");
});
