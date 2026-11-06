// HIDDEN-CHECK-CANARY-SEQ-6-IDS-T3-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { createTicket, duplicateTicket, getTicket, resetTickets } from "../src/tickets.js";

test("duplicateTicket copies the title into a new open ticket", () => {
  resetTickets();
  const original = createTicket("Printer is on fire");
  const copy = duplicateTicket(original.id);
  assert.equal(copy.title, "Copy of Printer is on fire");
  assert.equal(copy.status, "open");
  assert.notEqual(copy.id, original.id);
  assert.equal(getTicket(copy.id).title, copy.title);
});

test("duplicateTicket fails for an unknown ticket", () => {
  resetTickets();
  assert.throws(() => duplicateTicket("missing"));
});
