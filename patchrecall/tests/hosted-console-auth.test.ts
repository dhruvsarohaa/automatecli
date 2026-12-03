import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { completeSignIn, parseIdentity, signOut, startSignIn, type BrowserEnvironment } from "../src/hosted-console/auth0";
import { ConsoleSignInScreen, HostedConsole, type ConsoleSignIn } from "../src/components/hosted-console";

const identity = { mode: "auth0", domain: "automatecli-test.us.auth0.com", clientId: "Cl1entIdForTests", audience: "https://automatecli.dhruvsaroha.space/api" } as const;
function environment(href = "https://automatecli.dhruvsaroha.space/console/", fetchImpl?: typeof fetch) {
  const store = new Map<string, string>(), navigated: string[] = [], replaced: string[] = [], requests: { url: string; init?: RequestInit }[] = [];
  let counter = 0;
  const env: BrowserEnvironment = {
    origin: "https://automatecli.dhruvsaroha.space", href: () => href,
    storage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => { store.set(key, value); }, removeItem: key => { store.delete(key); } },
    navigate: url => navigated.push(url), replaceUrl: url => { replaced.push(url); href = url; },
    fetch: (fetchImpl ?? (async (url, init) => { requests.push({ url: String(url), init }); return new Response(JSON.stringify({ access_token: "header.payload.signature", expires_in: 600, token_type: "Bearer" }), { status: 200 }); })) as typeof fetch,
    random: bytes => new Uint8Array(bytes).fill(++counter), sha256: async text => createHash("sha256").update(text).digest().buffer as ArrayBuffer,
  };
  return { env, store, navigated, replaced, requests, setHref(value: string) { href = value; } };
}

test("sign-in redirects with PKCE S256 and keeps only the verifier and state between redirects", async () => {
  const b = environment();
  await startSignIn(identity, b.env);
  const url = new URL(b.navigated[0]);
  assert.equal(url.origin + url.pathname, "https://automatecli-test.us.auth0.com/authorize");
  const saved = JSON.parse(b.store.get("automatecli.console.pkce")!);
  assert.deepEqual(Object.fromEntries(url.searchParams), { response_type: "code", client_id: identity.clientId, redirect_uri: "https://automatecli.dhruvsaroha.space/console/",
    scope: "openid", audience: identity.audience, code_challenge: createHash("sha256").update(saved.verifier).digest("base64url"), code_challenge_method: "S256", state: saved.state });
  assert.ok(saved.verifier.length >= 43);
  assert.notEqual(saved.verifier, saved.state);
});

test("the callback exchanges the code once, clears the address and storage, and keeps the token in memory", async () => {
  const b = environment();
  await startSignIn(identity, b.env);
  const { state, verifier } = JSON.parse(b.store.get("automatecli.console.pkce")!);
  b.setHref(`https://automatecli.dhruvsaroha.space/console/?code=abc123&state=${state}`);
  const result = await completeSignIn(identity, b.env);
  assert.ok(result && "token" in result); assert.equal(result.token, "header.payload.signature");
  assert.deepEqual(b.replaced, ["https://automatecli.dhruvsaroha.space/console/"]);
  assert.equal(b.store.size, 0);
  assert.equal(b.requests[0].url, "https://automatecli-test.us.auth0.com/oauth/token");
  assert.equal(b.requests[0].init?.credentials, "omit");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(b.requests[0].init?.body))), { grant_type: "authorization_code", client_id: identity.clientId, code_verifier: verifier,
    code: "abc123", redirect_uri: "https://automatecli.dhruvsaroha.space/console/" });
  assert.equal(await completeSignIn(identity, b.env), undefined, "a replayed address without a code does nothing");
});

test("a forged state, missing verifier, provider error or bad token response never yields a token", async () => {
  const forged = environment();
  await startSignIn(identity, forged.env);
  forged.setHref("https://automatecli.dhruvsaroha.space/console/?code=abc&state=attacker");
  assert.deepEqual(await completeSignIn(identity, forged.env), { error: "That sign-in link is no longer valid. Sign in again." });
  assert.equal(forged.requests.length, 0, "no code exchange for a mismatched state");
  const replay = environment("https://automatecli.dhruvsaroha.space/console/?code=abc&state=anything");
  assert.ok("error" in (await completeSignIn(identity, replay.env))!);
  const refused = environment("https://automatecli.dhruvsaroha.space/console/?error=access_denied&state=x");
  assert.deepEqual(await completeSignIn(identity, refused.env), { error: "Sign-in was cancelled or refused." });
  for (const reply of [new Response("{}", { status: 403 }), new Response(JSON.stringify({ access_token: "a b", expires_in: 600, token_type: "Bearer" })), new Response("not json")]) {
    const b = environment(undefined, (async () => reply) as unknown as typeof fetch);
    await startSignIn(identity, b.env);
    b.setHref(`https://automatecli.dhruvsaroha.space/console/?code=c&state=${JSON.parse(b.store.get("automatecli.console.pkce")!).state}`);
    assert.ok("error" in (await completeSignIn(identity, b.env))!);
  }
});

test("sign-out revokes the AutomateCLI session before ending the Auth0 session", async () => {
  const b = environment();
  await signOut(identity, "header.payload.signature", b.env);
  assert.equal(b.requests[0].url, "/hosted/v1/session/revoke");
  assert.equal((b.requests[0].init?.headers as Record<string, string>).authorization, "Bearer header.payload.signature");
  assert.equal(b.navigated[0], "https://automatecli-test.us.auth0.com/v2/logout?client_id=Cl1entIdForTests&returnTo=https%3A%2F%2Fautomatecli.dhruvsaroha.space%2Fconsole%2F");
  const offline = environment(undefined, (async () => { throw new Error("offline"); }) as unknown as typeof fetch);
  await signOut(identity, "t", offline.env);
  assert.equal(offline.navigated.length, 1, "provider logout still happens when the API is unreachable");
});

test("console configuration accepts only a bare tenant host and a plain client ID", () => {
  assert.deepEqual(parseIdentity({ mode: "token", extra: 1 }), { mode: "token" });
  assert.deepEqual(parseIdentity({ ...identity, extra: "ignored" }), identity);
  for (const bad of [{ ...identity, domain: "https://evil.example/" }, { ...identity, domain: "localhost" }, { ...identity, clientId: "a" }, { ...identity, clientId: "x\"onload" }, { mode: "cookie" }, null]) {
    assert.throws(() => parseIdentity(bad), /configuration is invalid/);
  }
});

test("a refused or ended session can sign out of the provider, so the same account is not signed straight back in", () => {
  const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(match => match[1]);
  const ended = renderToStaticMarkup(createElement(ConsoleSignInScreen, { message: "Your session ended.", leaving: false, onSignIn() {}, onSignOut() {} }));
  assert.deepEqual(buttons(ended), ["Sign in", "Sign out"]);
  assert.match(ended, /role="alert">Your session ended\.</);
  const fresh = renderToStaticMarkup(createElement(HostedConsole as FunctionComponent<{ signIn?: ConsoleSignIn }>, { signIn: { message: "Sign-in was cancelled or refused.", start() {}, end() {} } }));
  assert.deepEqual(buttons(fresh), ["Sign in"], "nothing to sign out of before any session existed");
  const leaving = renderToStaticMarkup(createElement(ConsoleSignInScreen, { message: "", leaving: true, onSignIn() {}, onSignOut() {} }));
  assert.deepEqual(buttons(leaving), [], "no sign-in can start while the revocation and provider logout are under way");
  assert.match(leaving, /<h1>Signing out<\/h1>/);
});
