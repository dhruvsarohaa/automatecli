export function createSession(userId, ttlMs = 3600000) {
  return { userId, createdAt: Date.now(), ttlMs };
}

export function isExpired(session) {
  return Date.now() - session.createdAt > session.ttlMs;
}
