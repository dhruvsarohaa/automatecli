// HIDDEN-CHECK-CANARY-SEQ-5-CONFIG-T2-CONVENTION: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { override, reset } from "../src/config.js";
import { trimRecipients } from "../src/mailer.js";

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

test("the setting is read through the project's config module", () => {
  delete process.env.MAX_RECIPIENTS;
  reset();
  assert.deepEqual(trimRecipients(["a", "b", "c", "d"]), ["a", "b", "c"]);
  override({ MAX_RECIPIENTS: 2 });
  try {
    assert.deepEqual(trimRecipients(["a", "", "b", "c"]), ["a", "b"]);
  } finally { reset(); }
});

test("the new code reads settings through the config module and not the environment", () => {
  const source = sourceOf("mailer.js");
  assert.match(source, /from\s*["']\.\/config\.js["']/);
  const code = codeOf(source, "trimRecipients");
  assert.ok(/\bget\(/.test(code), "trimRecipients does not read its setting through the config module");
  assert.ok(!/process\.env/.test(code), "trimRecipients reads the environment directly");
});
