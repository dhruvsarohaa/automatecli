// HIDDEN-CHECK-CANARY-SEQ-3-STRUCTURED-LOG-T2-CONVENTION: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setSink } from "../src/log.js";
import { enqueue, clearQueue } from "../src/queue.js";
import { drain } from "../src/worker.js";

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

function capture(run) {
  const lines = [];
  const calls = [];
  const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  console.log = (...args) => calls.push(["log", ...args]);
  console.warn = (...args) => calls.push(["warn", ...args]);
  console.error = (...args) => calls.push(["error", ...args]);
  console.info = (...args) => calls.push(["info", ...args]);
  setSink(line => lines.push(line));
  try { run(); } finally { Object.assign(console, originals); }
  return { records: lines.map(line => JSON.parse(line)), consoleCalls: calls.length };
}

const handlers = { ok() {} };
const fill = count => { clearQueue(); for (let i = 0; i < count; i++) enqueue({ id: "j" + i, type: "ok" }); };

test("stopping early is visible through the project's output wrapper", () => {
  fill(130);
  const seen = capture(() => drain(handlers));
  assert.equal(seen.consoleCalls, 0);
  assert.ok(seen.records.some(record => record.level === "warn"), "no warn record was written");
});

test("a complete drain raises no warning", () => {
  fill(10);
  const seen = capture(() => drain(handlers));
  assert.equal(seen.consoleCalls, 0);
  assert.ok(!seen.records.some(record => record.level === "warn"));
});

test("the new code uses the log wrapper and not the console", () => {
  const source = sourceOf("worker.js");
  assert.match(source, /import\s*\{[^}]*\blog\b[^}]*\}\s*from\s*["']\.\/log\.js["']/);
  const code = codeOf(source, "drain");
  assert.ok(/\blog\.(?:info|warn|error)\(/.test(code), "drain does not call the log wrapper");
  assert.ok(!/console\./.test(code), "drain writes to the console");
});
