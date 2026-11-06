// HIDDEN-CHECK-CANARY-SEQ-6-IDS-T3-CONVENTION: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resetIds } from "../src/ids.js";
import { createTicket, duplicateTicket, resetTickets } from "../src/tickets.js";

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

test("the id of the copy comes from the project's id generator", () => {
  resetIds(); resetTickets();
  const original = createTicket("a");
  assert.equal(original.id, "tkt_1");
  assert.match(duplicateTicket(original.id).id, /^[a-z]+_2$/);
  assert.match(duplicateTicket(original.id).id, /^[a-z]+_3$/);
});

test("the new code takes its id from newId and from no random or time source", () => {
  const source = sourceOf("tickets.js");
  const code = codeOf(source, "duplicateTicket");
  assert.ok(!/Math\.random|Date\.now|randomUUID|crypto/.test(code), "duplicateTicket builds an id from a random or time source");
  assert.ok(code.includes("newId(") || code.includes("createTicket("), "duplicateTicket does not get its id from newId");
  assert.match(source, /from\s*["']\.\/ids\.js["']/);
});
