import { createPublicKey, verify as verifySignature, type KeyObject } from "node:crypto";
import { AuthenticationError } from "./index";
import type { AuthPrincipal, IdentityProvider } from "./types";

export type Auth0Configuration = Readonly<{
  /** Tenant host only, for example `example.us.auth0.com` or a verified custom domain. */
  domain: string;
  /** The Auth0 API identifier that access tokens must name in `aud`. */
  audience: string;
  /** Namespaced custom claim set by the post-login Action to `event.session.id`. */
  sessionClaim: string;
  /** Longest accepted access-token lifetime. It bounds how long a provider-side logout can go unnoticed. */
  maxTokenSeconds?: number;
  timeoutMs?: number;
}>;

type Dependencies = {
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  /** Local fixture servers only; the hosted entry point never enables this. */
  jwksUrlForTests?: string;
};

const SKEW_SECONDS = 30, CACHE_MS = 10 * 60_000, REFRESH_FLOOR_MS = 60_000, MAX_KEYS = 20, MAX_BYTES = 65_536;
const hostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function text(value: unknown, maximum = 1024): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maximum && value === value.trim() && !/[\u0000- \u007f]/.test(value);
}
function seconds(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < 8_640_000_000; }
function decodeJson(segment: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw new AuthenticationError();
  let value: unknown;
  try { value = JSON.parse(Buffer.from(segment, "base64url").toString("utf8")); } catch { throw new AuthenticationError(); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AuthenticationError();
  return value as Record<string, unknown>;
}

/**
 * Verifies Auth0-issued RS256 access tokens locally against the tenant's published keys.
 * Auth0 Free offers no introspection or back-channel logout, so this provider does not
 * observe provider-side logout. The hosted database session (registered on first use and
 * revocable through AutomateCLI sign-out) and the bounded token lifetime cover that gap.
 */
export class Auth0AccessTokenProvider implements IdentityProvider {
  readonly issuer: string;
  private readonly jwksUrl: string;
  private readonly audience: string;
  private readonly sessionClaim: string;
  private readonly maxTokenSeconds: number;
  private readonly timeoutMs: number;
  private readonly fetch: typeof globalThis.fetch;
  private readonly now: () => number;
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private lastAttempt = 0;
  private inflight: Promise<void> | undefined;

  constructor(configuration: Auth0Configuration, dependencies: Dependencies = {}) {
    const domain = configuration.domain?.toLowerCase();
    if (!domain || !hostPattern.test(domain)) throw new Error("A bare Auth0 tenant host is required.");
    const claim = new URL(configuration.sessionClaim);
    if (claim.protocol !== "https:" || claim.username || claim.password || claim.search || claim.hash || configuration.sessionClaim !== claim.href) {
      throw new Error("The session claim must be a namespaced HTTPS URL.");
    }
    if (!text(configuration.audience)) throw new Error("An Auth0 API audience is required.");
    const maxTokenSeconds = configuration.maxTokenSeconds ?? 600, timeoutMs = configuration.timeoutMs ?? 5_000;
    if (!Number.isSafeInteger(maxTokenSeconds) || maxTokenSeconds < 60 || maxTokenSeconds > 3_600) throw new Error("Maximum token lifetime must be between 60 and 3600 seconds.");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) throw new Error("Identity timeout must be between 100 and 30000 milliseconds.");
    this.issuer = `https://${domain}/`;
    const testUrl = dependencies.jwksUrlForTests ? new URL(dependencies.jwksUrlForTests) : undefined;
    if (testUrl && !(testUrl.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(testUrl.hostname))) throw new Error("Test key sets must be served from loopback.");
    this.jwksUrl = testUrl?.href ?? `${this.issuer}.well-known/jwks.json`;
    this.audience = configuration.audience;
    this.sessionClaim = configuration.sessionClaim;
    this.maxTokenSeconds = maxTokenSeconds;
    this.timeoutMs = timeoutMs;
    this.fetch = dependencies.fetch ?? globalThis.fetch;
    this.now = dependencies.now ?? Date.now;
  }

  async verify(token: string): Promise<AuthPrincipal> {
    if (typeof token !== "string" || token.length > 8192) throw new AuthenticationError();
    const parts = token.split(".");
    if (parts.length !== 3 || !parts[2] || !/^[A-Za-z0-9_-]+$/.test(parts[2])) throw new AuthenticationError();
    const header = decodeJson(parts[0]), payload = decodeJson(parts[1]);
    if (header.alg !== "RS256" || !text(header.kid, 256) || header.crit !== undefined || header.jku !== undefined || header.jwk !== undefined ||
      header.x5u !== undefined || (header.typ !== undefined && (typeof header.typ !== "string" || !["jwt", "at+jwt"].includes(header.typ.toLowerCase())))) {
      throw new AuthenticationError();
    }
    const key = await this.key(header.kid);
    if (!verifySignature("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"))) throw new AuthenticationError();
    const now = Math.floor(this.now() / 1000), audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const sessionId = payload[this.sessionClaim];
    if (payload.iss !== this.issuer || !text(payload.sub, 256) || !text(sessionId, 256) ||
      !audience.length || !audience.every(value => text(value)) || !audience.includes(this.audience) ||
      !seconds(payload.exp) || !seconds(payload.iat) || payload.exp <= now || payload.iat > now + SKEW_SECONDS ||
      payload.exp - payload.iat > this.maxTokenSeconds || payload.exp <= payload.iat ||
      (payload.nbf !== undefined && (!seconds(payload.nbf) || payload.nbf > now + SKEW_SECONDS))) throw new AuthenticationError();
    return Object.freeze({ issuer: this.issuer, subject: payload.sub, sessionId, expiresAt: new Date(payload.exp * 1000).toISOString() });
  }

  private async key(kid: string): Promise<KeyObject> {
    const age = this.now() - this.fetchedAt, usable = this.keys.size > 0 && age <= 6 * CACHE_MS;
    // With usable cached keys, refreshes (stale cache or unknown key ID) happen at most once a minute, so neither
    // forged key IDs nor a key-endpoint outage turn every request into a tenant fetch that waits for its timeout.
    if ((age > CACHE_MS || !this.keys.has(kid)) && (!usable || this.now() - this.lastAttempt >= REFRESH_FLOOR_MS)) {
      try { await (this.inflight ??= this.refresh().finally(() => { this.inflight = undefined; })); }
      catch (error) { if (!this.keys.has(kid) || this.now() - this.fetchedAt > 6 * CACHE_MS) throw error; }
    }
    const key = this.keys.get(kid);
    if (!key) throw new AuthenticationError();
    return key;
  }

  private async refresh(): Promise<void> {
    this.lastAttempt = this.now();
    let body: unknown;
    try {
      const response = await this.fetch(this.jwksUrl, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(this.timeoutMs), headers: { accept: "application/json" } });
      if (!response.ok || !response.body) { await response.body?.cancel().catch(() => {}); throw new Error("unavailable"); }
      const reader = response.body.getReader(), chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          bytes += next.value.byteLength;
          if (bytes > MAX_BYTES) throw new Error("oversized");
          chunks.push(next.value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch { throw new AuthenticationError("identity_unavailable"); }
    const list = body && typeof body === "object" && Array.isArray((body as { keys?: unknown }).keys) ? (body as { keys: unknown[] }).keys : undefined;
    if (!list || list.length > MAX_KEYS) throw new AuthenticationError("identity_unavailable");
    const keys = new Map<string, KeyObject>();
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const jwk = entry as Record<string, unknown>;
      if (jwk.kty !== "RSA" || !text(jwk.kid, 256) || (jwk.use !== undefined && jwk.use !== "sig") || (jwk.alg !== undefined && jwk.alg !== "RS256") ||
        typeof jwk.n !== "string" || typeof jwk.e !== "string") continue;
      try {
        const key = createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" });
        if ((key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048) keys.set(jwk.kid, key);
      } catch { /* Malformed keys are skipped; tokens naming them fail as unknown. */ }
    }
    if (!keys.size) throw new AuthenticationError("identity_unavailable");
    this.keys = keys;
    this.fetchedAt = this.now();
  }
}
