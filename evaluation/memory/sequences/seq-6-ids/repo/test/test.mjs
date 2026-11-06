import test from "node:test";
import assert from "node:assert/strict";
import { createTicket, getTicket, resetTickets } from "../src/tickets.js";
import { addNote, listComments, resetComments } from "../src/comments.js";

test.beforeEach(() => { resetTickets(); resetComments(); });

test("tickets start open and can be found", () => {
  const ticket = createTicket("Printer is on fire");
  assert.equal(ticket.status, "open");
  assert.equal(getTicket(ticket.id).title, "Printer is on fire");
  assert.equal(getTicket("missing"), null);
});

test("notes belong to a ticket", () => {
  const ticket = createTicket("Printer is on fire");
  addNote(ticket.id, "looking into it");
  assert.equal(listComments(ticket.id).length, 1);
  assert.throws(() => addNote("missing", "hello"));
});
