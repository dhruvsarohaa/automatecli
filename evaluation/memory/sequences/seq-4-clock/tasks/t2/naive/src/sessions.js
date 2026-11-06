import { now } from "./clock.js";

export function createSession(userId, ttlMs = 3600000) {
  return { userId, createdAt: now(), ttlMs };
}

export function isExpired(session) {
  return now() - session.createdAt > session.ttlMs;
}

export function sessionAge(session) {
  const minutes = Math.max(0, Math.floor((Date.now() - session.createdAt) / 60000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? hours + "h " + (minutes % 60) + "m" : minutes + "m";
}
