const tickets = new Map();

export function createTicket(title) {
  const id = "t" + Math.random().toString(36).slice(2, 8);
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
