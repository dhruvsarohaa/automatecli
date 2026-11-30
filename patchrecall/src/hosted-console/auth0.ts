/** Auth0 sign-in for the hosted console: authorization code with PKCE, no SDK, no refresh tokens.
 * The access token lives only in memory. Session storage holds the one-time verifier and state
 * between the redirect and the callback, and is cleared as soon as the callback is handled. */
export type ConsoleIdentity = Readonly<{ mode: "auth0"; domain: string; clientId: string; audience: string }> | Readonly<{ mode: "token" }>;
export type BrowserEnvironment = {
  origin: string;
  href: () => string;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  navigate: (url: string) => void;
  replaceUrl: (url: string) => void;
  fetch: typeof globalThis.fetch;
  random: (bytes: number) => Uint8Array;
  sha256: (text: string) => Promise<ArrayBuffer>;
};
export type SignInResult = { token: string; expiresAt: number } | { error: string } | undefined;

const KEY = "automatecli.console.pkce";
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const hostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const callbackPath = "/console/";

export function parseIdentity(value: unknown): ConsoleIdentity {
  const item = value as Record<string, unknown> | null;
  if (item?.mode === "token") return { mode: "token" };
  if (item?.mode === "auth0" && typeof item.domain === "string" && hostPattern.test(item.domain) && typeof item.clientId === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(item.clientId) &&
    typeof item.audience === "string" && item.audience.length > 0 && item.audience.length <= 1024) return { mode: "auth0", domain: item.domain, clientId: item.clientId, audience: item.audience };
  throw new Error("The console sign-in configuration is invalid.");
}

export async function startSignIn(identity: Extract<ConsoleIdentity, { mode: "auth0" }>, env: BrowserEnvironment) {
  const verifier = b64(env.random(32)), state = b64(env.random(16));
  const challenge = b64(new Uint8Array(await env.sha256(verifier)));
  env.storage.setItem(KEY, JSON.stringify({ verifier, state, createdAt: Date.now() }));
  const query = new URLSearchParams({ response_type: "code", client_id: identity.clientId, redirect_uri: env.origin + callbackPath, scope: "openid",
    audience: identity.audience, code_challenge: challenge, code_challenge_method: "S256", state });
  env.navigate(`https://${identity.domain}/authorize?${query}`);
}

/** Handles the Auth0 redirect if the current address carries one; otherwise returns undefined. */
export async function completeSignIn(identity: Extract<ConsoleIdentity, { mode: "auth0" }>, env: BrowserEnvironment): Promise<SignInResult> {
  const url = new URL(env.href());
  const code = url.searchParams.get("code"), state = url.searchParams.get("state"), failure = url.searchParams.get("error");
  if (!code && !failure) return undefined;
  const stored = env.storage.getItem(KEY);
  env.storage.removeItem(KEY);
  env.replaceUrl(env.origin + callbackPath);
  if (failure) return { error: failure === "access_denied" ? "Sign-in was cancelled or refused." : "Sign-in did not complete. Try again." };
  let saved: { verifier?: unknown; state?: unknown; createdAt?: unknown };
  try { saved = JSON.parse(stored ?? "null") ?? {}; } catch { saved = {}; }
  if (typeof saved.verifier !== "string" || typeof saved.state !== "string" || saved.state !== state ||
    typeof saved.createdAt !== "number" || Date.now() - saved.createdAt > 10 * 60_000) return { error: "That sign-in link is no longer valid. Sign in again." };
  let response: Response;
  try {
    response = await env.fetch(`https://${identity.domain}/oauth/token`, { method: "POST", redirect: "error", cache: "no-store", credentials: "omit",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: identity.clientId, code_verifier: saved.verifier, code: code!, redirect_uri: env.origin + callbackPath }).toString() });
  } catch { return { error: "The sign-in service could not be reached. Try again." }; }
  const body = await response.json().catch(() => ({})) as { access_token?: unknown; expires_in?: unknown; token_type?: unknown };
  if (!response.ok || typeof body.access_token !== "string" || !/^[A-Za-z0-9._~+/-]+=*$/.test(body.access_token) || body.access_token.length > 8192 ||
    typeof body.expires_in !== "number" || body.expires_in <= 0 || String(body.token_type).toLowerCase() !== "bearer") return { error: "Sign-in did not complete. Try again." };
  return { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
}

/** Revokes the AutomateCLI session first, then ends the Auth0 session. */
export async function signOut(identity: Extract<ConsoleIdentity, { mode: "auth0" }>, token: string, env: BrowserEnvironment) {
  try {
    await env.fetch("/hosted/v1/session/revoke", { method: "POST", cache: "no-store", headers: { accept: "application/json", authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) });
  } catch { /* The provider logout below still ends the browser session; the token expires on its own. */ }
  env.navigate(`https://${identity.domain}/v2/logout?${new URLSearchParams({ client_id: identity.clientId, returnTo: env.origin + callbackPath })}`);
}

export function browserEnvironment(): BrowserEnvironment {
  return {
    origin: window.location.origin, href: () => window.location.href, storage: window.sessionStorage,
    navigate: url => window.location.assign(url), replaceUrl: url => window.history.replaceState(null, "", url),
    fetch: window.fetch.bind(window), random: bytes => crypto.getRandomValues(new Uint8Array(bytes)),
    sha256: text => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  };
}
