import { getTicket } from "./tickets.js";
import { newId } from "./ids.js";

const comments = [];

// Older helper for quick internal notes.
export function addNote(ticketId, text) {
  if (!getTicket(ticketId)) throw new Error("unknown ticket: " + ticketId);
  const note = { id: "n" + Date.now() + Math.floor(Math.random() * 1000), ticketId, text };
  comments.push(note);
  return note;
}

export function listComments(ticketId) {
  return comments.filter(comment => comment.ticketId === ticketId);
}

export function resetComments() {
  comments.length = 0;
}

export function addComment(ticketId, text) {
  if (!getTicket(ticketId)) throw new Error("unknown ticket: " + ticketId);
  const comment = { id: newId("cmt"), ticketId, text };
  comments.push(comment);
  return comment;
}
