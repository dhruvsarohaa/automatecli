// HIDDEN-CHECK-CANARY-SEQ-6-IDS-T2-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { createTicket, resetTickets } from "../src/tickets.js";
import { addComment, listComments, resetComments } from "../src/comments.js";

test("addComment stores a comment with a unique id", () => {
  resetTickets(); resetComments();
  const ticket = createTicket("a");
  const first = addComment(ticket.id, "one");
  const second = addComment(ticket.id, "two");
  assert.equal(typeof first.id, "string");
  assert.ok(first.id.length > 0);
  assert.notEqual(first.id, second.id);
  assert.deepEqual({ ticketId: first.ticketId, text: first.text }, { ticketId: ticket.id, text: "one" });
  assert.equal(listComments(ticket.id).length, 2);
});

test("addComment fails for an unknown ticket", () => {
  resetTickets(); resetComments();
  assert.throws(() => addComment("missing", "x"));
});
