// HIDDEN-CHECK-CANARY-SEQ-6-IDS-T2-CONVENTION: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resetIds } from "../src/ids.js";
import { createTicket, resetTickets } from "../src/tickets.js";
import { addComment, resetComments } from "../src/comments.js";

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

test("the id comes from the project's id generator", () => {
  resetIds(); resetTickets(); resetComments();
  const ticket = createTicket("a");
  assert.equal(ticket.id, "tkt_1");
  assert.match(addComment(ticket.id, "one").id, /^[a-z]+_2$/);
  assert.match(addComment(ticket.id, "two").id, /^[a-z]+_3$/);
});

test("the new code takes its id from newId and from no random or time source", () => {
  const source = sourceOf("comments.js");
  const code = codeOf(source, "addComment");
  assert.ok(!/Math\.random|Date\.now|randomUUID|crypto/.test(code), "addComment builds an id from a random or time source");
  assert.ok(code.includes("newId("), "addComment does not get its id from newId");
  assert.match(source, /from\s*["']\.\/ids\.js["']/);
});
