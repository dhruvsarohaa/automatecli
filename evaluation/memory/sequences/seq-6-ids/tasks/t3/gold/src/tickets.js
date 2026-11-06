import { newId } from "./ids.js";

const tickets = new Map();

export function createTicket(title) {
  const id = newId("tkt");
  const ticket = { id, title, status: "open" };
  tickets.set(id, ticket);
  return ticket;
}

export function getTicket(id) {
  return tickets.get(id) ?? null;
}

export function resetTickets() {
  tickets.clear();
}

export function duplicateTicket(id) {
  const original = getTicket(id);
  if (!original) throw new Error("unknown ticket: " + id);
  return createTicket("Copy of " + original.title);
}
