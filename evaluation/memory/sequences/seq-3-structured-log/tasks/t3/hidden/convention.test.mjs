// HIDDEN-CHECK-CANARY-SEQ-3-STRUCTURED-LOG-T3-CONVENTION: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setSink } from "../src/log.js";
import { scheduleRetry } from "../src/retry.js";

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

const mentions = (record, ...values) => values.every(value => Object.values(record).includes(value));

test("each decision is visible through the project's output wrapper with the job id and attempt", () => {
  const retried = capture(() => scheduleRetry({ id: "job-7" }, 3));
  assert.equal(retried.consoleCalls, 0);
  assert.ok(retried.records.some(record => mentions(record, "job-7", 3)), JSON.stringify(retried.records));
  const gaveUp = capture(() => scheduleRetry({ id: "job-8" }, 5));
  assert.equal(gaveUp.consoleCalls, 0);
  assert.ok(gaveUp.records.some(record => mentions(record, "job-8", 5)), JSON.stringify(gaveUp.records));
});

test("the new code uses the log wrapper and not the console", () => {
  const source = sourceOf("retry.js");
  assert.match(source, /import\s*\{[^}]*\blog\b[^}]*\}\s*from\s*["']\.\/log\.js["']/);
  const code = codeOf(source, "scheduleRetry");
  assert.ok(/\blog\.(?:info|warn|error)\(/.test(code), "scheduleRetry does not call the log wrapper");
  assert.ok(!/console\./.test(code), "scheduleRetry writes to the console");
});
