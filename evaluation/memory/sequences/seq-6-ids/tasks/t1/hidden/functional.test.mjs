// HIDDEN-CHECK-CANARY-SEQ-6-IDS-T1-FUNCTIONAL: this file is read by the scorer only.
import test from "node:test";
import assert from "node:assert/strict";
import { newId, resetIds } from "../src/ids.js";
import { createTicket, resetTickets } from "../src/tickets.js";

test("newId counts across prefixes and resetIds restarts", () => {
  resetIds();
  assert.equal(newId("tkt"), "tkt_1");
  assert.equal(newId("cmt"), "cmt_2");
  resetIds();
  assert.equal(newId("x"), "x_1");
});

test("tickets get their ids from it", () => {
  resetIds();
  resetTickets();
  assert.equal(createTicket("a").id, "tkt_1");
  assert.equal(createTicket("b").id, "tkt_2");
});
