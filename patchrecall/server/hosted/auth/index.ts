import type { IncomingMessage } from "node:http";
import type { AuthPrincipal, IdentityProvider } from "./types";
export type { AuthPrincipal, IdentityProvider } from "./types";

export class AuthenticationError extends Error {
  readonly status: 401 | 503;
  constructor(readonly code: "unauthenticated" | "identity_unavailable" = "unauthenticated") {
    super(code === "unauthenticated" ? "Authentication is required." : "Identity verification is unavailable.");
    this.name = "AuthenticationError";
    this.status = code === "unauthenticated" ? 401 : 503;
  }
}

function validBearer(token: string): boolean {
  return token.length > 0 && token.length <= 8192 && /^[A-Za-z0-9\-._~+/]+=*$/.test(token);
}

/** Cookies, query parameters and client identity/workspace claims are not authentication. */
export async function authenticateRequest(
  request: Pick<IncomingMessage, "headers" | "rawHeaders">,
  provider: IdentityProvider,
): Promise<AuthPrincipal> {
  const authorizationCount = request.rawHeaders.reduce((count, value, index) =>
    index % 2 === 0 && value.toLowerCase() === "authorization" ? count + 1 : count, 0);
  const header = request.headers.authorization;
  if (authorizationCount !== 1 || typeof header !== "string") throw new AuthenticationError();
  const match = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/i.exec(header);
  if (!match || !validBearer(match[1])) throw new AuthenticationError();
  try { return await provider.verify(match[1]); }
  catch (error) {
    if (error instanceof AuthenticationError) throw error;
    throw new AuthenticationError("identity_unavailable");
  }
}

export type IntrospectionConfiguration = Readonly<{
  endpoint: string;
  issuer: string;
  audience: string;
  clientId: string;
  clientSecret: string;
  timeoutMs?: number;
}>;

type ProviderDependencies = {
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  /** Local fixture servers only; the hosted entry point never enables this. */
  allowLoopbackHttpForTests?: boolean;
};

function boundedText(value: unknown, maximum = 1024): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maximum && value === value.trim() && !/[\u0000-\u0020\u007f]/.test(value);
}

function formComponent(value: string): string { return new URLSearchParams({ value }).toString().slice(6); }

async function boundedJson(response: Response): Promise<Record<string, unknown>> {
  if (!response.body) throw new AuthenticationError("identity_unavailable");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > 65_536) throw new AuthenticationError("identity_unavailable");
      chunks.push(result.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AuthenticationError("identity_unavailable");
  return value as Record<string, unknown>;
}

/** RFC 7662 plus a required provider sid extension. Signature-only JWT checks cannot detect logout. */
export class HttpIntrospectionProvider implements IdentityProvider {
  private readonly endpoint: string;
  private readonly issuer: string;
  private readonly audience: string;
  private readonly authorization: string;
  private readonly timeoutMs: number;
  private readonly fetch: typeof globalThis.fetch;
  private readonly now: () => number;

  constructor(configuration: IntrospectionConfiguration, dependencies: ProviderDependencies = {}) {
    const endpoint = new URL(configuration.endpoint);
    const testLoopback = dependencies.allowLoopbackHttpForTests === true && endpoint.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(endpoint.hostname);
    if ((endpoint.protocol !== "https:" && !testLoopback) || endpoint.username || endpoint.password || endpoint.hash || endpoint.search) {
      throw new Error("An HTTPS introspection endpoint without URL credentials, query or fragment is required.");
    }
    const issuer = new URL(configuration.issuer);
    if (issuer.protocol !== "https:" || issuer.username || issuer.password || issuer.search || issuer.hash) throw new Error("A fixed HTTPS identity issuer is required.");
    if (!boundedText(configuration.audience) || !boundedText(configuration.clientId) || !configuration.clientSecret || configuration.clientSecret.length > 4096 || /[\r\n\u0000]/.test(configuration.clientSecret)) {
      throw new Error("Identity audience and confidential-client credentials are required.");
    }
    const timeoutMs = configuration.timeoutMs ?? 5000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) throw new Error("Identity timeout must be between 100 and 30000 milliseconds.");
    this.endpoint = endpoint.href;
    this.issuer = configuration.issuer;
    this.audience = configuration.audience;
    this.authorization = `Basic ${Buffer.from(`${formComponent(configuration.clientId)}:${formComponent(configuration.clientSecret)}`).toString("base64")}`;
    this.timeoutMs = timeoutMs;
    this.fetch = dependencies.fetch ?? globalThis.fetch;
    this.now = dependencies.now ?? Date.now;
  }

  async verify(token: string): Promise<AuthPrincipal> {
    if (!validBearer(token)) throw new AuthenticationError();
    try {
      const response = await this.fetch(this.endpoint, {
        method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(this.timeoutMs),
        headers: { authorization: this.authorization, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({ token, token_type_hint: "access_token" }).toString(),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new AuthenticationError("identity_unavailable");
      }
      const result = await boundedJson(response);
      const audience = Array.isArray(result.aud) ? result.aud : [result.aud];
      if (result.active !== true || !boundedText(result.sub) || !boundedText(result.sid) ||
        typeof result.exp !== "number" || !Number.isSafeInteger(result.exp) || result.exp <= this.now() / 1000 || result.exp > 8_640_000_000_000 ||
        (result.nbf !== undefined && (typeof result.nbf !== "number" || !Number.isSafeInteger(result.nbf) || result.nbf > this.now() / 1000)) ||
        !audience.every(value => boundedText(value)) || !audience.includes(this.audience) ||
        (result.iss !== undefined && result.iss !== this.issuer) ||
        (result.token_type !== undefined && (typeof result.token_type !== "string" || result.token_type.toLowerCase() !== "bearer"))) throw new AuthenticationError();
      return Object.freeze({ issuer: this.issuer, subject: result.sub, sessionId: result.sid, expiresAt: new Date(result.exp * 1000).toISOString() });
    } catch (error) {
      if (error instanceof AuthenticationError) throw error;
      throw new AuthenticationError("identity_unavailable");
    }
  }
}

export { Auth0AccessTokenProvider, type Auth0Configuration } from "./auth0";

/** Accepts a provider-verified principal only once the hosted database has an active session for an enrolled account. */
export function verifiedSessionIdentity(provider: IdentityProvider, sessions: { register(principal: AuthPrincipal): Promise<boolean> }): IdentityProvider {
  return { async verify(token) {
    const principal = await provider.verify(token);
    let registered: boolean;
    try { registered = await sessions.register(principal); }
    catch { throw new AuthenticationError("identity_unavailable"); }
    if (!registered) throw new AuthenticationError();
    return principal;
  } };
}
