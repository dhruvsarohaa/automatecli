import { now } from "./clock.js";

export function createSession(userId, ttlMs = 3600000) {
  return { userId, createdAt: now(), ttlMs };
}

export function isExpired(session) {
  return now() - session.createdAt > session.ttlMs;
}
