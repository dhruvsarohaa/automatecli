import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { failureCode, networkFailure, postJson, previewExpired, readFailure, safeHttpsUrl, sessionDelay, type Access } from "../src/hosted-console/http";
import { formatTime, usdMicrounits } from "../src/hosted-console/format";
import { projectFailure, revokeDeviceFailure, secretFailure, unconfirmed } from "../src/hosted-console/messages";
import { ConfirmAction, HostedErrorBoundary, QueryStatus, Time } from "../src/components/hosted-ui";
import { FirstRunGuide, ReadOnlyNotice } from "../src/components/hosted-onboarding";
import { SecretRow } from "../src/components/hosted-secrets";
import { DeviceRow } from "../src/components/hosted-devices";
import { PublicationActivity } from "../src/components/hosted-publication";
import type { HostedSecret } from "../server/hosted/secrets/types";
import type { HostedRunnerDevice } from "../server/persistence/postgres/types";
import type { PublicationOperation } from "../server/hosted/publication/types";

const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(match => match[1]);
function access(calls: string[] = []): Access {
  return { token: "t", revision: 0, onExpired: () => { calls.push("expired"); }, onForbidden: () => { calls.push("forbidden"); } };
}
async function withFetch<T>(reply: Response | (() => never), run: (requests: { url: string; init?: RequestInit }[]) => Promise<T>) {
  const original = globalThis.fetch, requests: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => { requests.push({ url: String(url), init }); return typeof reply === "function" ? reply() : reply; }) as typeof fetch;
  try { return await run(requests); } finally { globalThis.fetch = original; }
}

test("read failures say what happened and offer a retry only when a second attempt can work", () => {
  assert.equal(readFailure(403, "access_denied").retryable, false);
  assert.match(readFailure(403).message, /access to this view has changed/);
  assert.deepEqual(readFailure(501, "runner_enrollment_not_enabled"), { message: "Device enrollment is unavailable for this service.", retryable: false });
  assert.match(readFailure(501, "secret_service_not_enabled").message, /Secrets are unavailable/);
  assert.equal(readFailure(404).retryable, false);
  assert.match(readFailure(429).message, /busy/);
  assert.match(readFailure(503, "identity_unavailable").message, /Sign-in verification/);
  for (const status of [500, 502, 503]) assert.deepEqual(readFailure(status), { message: "The service could not load this view.", retryable: true });
  assert.match(networkFailure(new DOMException("t", "TimeoutError")).message, /took too long/);
  assert.match(networkFailure(new TypeError("Failed to fetch")).message, /Check your connection/);
  for (const message of [readFailure(500).message, networkFailure().message]) assert.match(message, /could not load/, "stable wording the browser journey and screen readers rely on");
});

test("the session clock never goes negative, and an unknown expiry stays unknown", () => {
  assert.equal(sessionDelay(undefined, 1_000), undefined);
  assert.equal(sessionDelay(Number.NaN, 1_000), undefined);
  assert.equal(sessionDelay(5_000, 1_000), 4_000);
  assert.equal(sessionDelay(1_000, 5_000), 0);
});

test("a preview with an unreadable or past expiry is never treated as approvable", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  assert.equal(previewExpired("2026-12-04T12:00:01Z", now), false);
  assert.equal(previewExpired("2026-12-04T12:00:00Z", now), true);
  assert.equal(previewExpired("not a date", now), true);
});

test("links render only for plain HTTPS addresses", () => {
  assert.equal(safeHttpsUrl("https://github.com/o/r/pull/7"), "https://github.com/o/r/pull/7");
  for (const bad of ["javascript:alert(1)", "http://github.com/o/r/pull/7", "https://user:pw@github.com/", "//github.com", "", undefined]) assert.equal(safeHttpsUrl(bad), undefined, String(bad));
});

test("a malformed amount or time shows as unavailable instead of throwing", () => {
  assert.equal(usdMicrounits("0"), "USD 0.00");
  assert.equal(usdMicrounits("25"), "USD 0.000025");
  assert.equal(usdMicrounits("1234567890"), "USD 1,234.56789");
  for (const bad of ["abc", "-5", "1.5", "", undefined, 5, "9".repeat(31)]) assert.equal(usdMicrounits(bad), "Unavailable", String(bad));
  assert.equal(formatTime("garbage"), undefined);
  assert.equal(formatTime(undefined), undefined);
  assert.match(renderToStaticMarkup(createElement(Time, { value: "garbage" })), /Time unavailable/);
  assert.match(renderToStaticMarkup(createElement(Time, { value: "2026-12-04T12:00:00Z" })), /<time class="hc-mono" dateTime="2026-12-04T12:00:00Z">/);
});

test("a refused write reports a session or membership change before returning", async () => {
  const calls: string[] = [];
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  await withFetch(reply(401, { error: "unauthorized" }), async () => {
    const result = await postJson("/x", access(calls), new AbortController().signal, { a: 1 });
    assert.deepEqual(result, { ok: false, status: 401, error: "unauthorized" });
  });
  await withFetch(reply(403, { error: "access_denied" }), async () => { await postJson("/x", access(calls), new AbortController().signal); });
  await withFetch(reply(403, { error: "secret_revoked" }), async () => { await postJson("/x", access(calls), new AbortController().signal); });
  assert.deepEqual(calls, ["expired", "forbidden"], "only a 401 and an access_denied 403 reach the session");
  const ok = await withFetch(reply(201, { id: "abc" }), async requests => {
    const result = await postJson<{ id: string }>("/y", access(calls), new AbortController().signal, { name: "n" });
    assert.equal(requests[0].init?.method, "POST");
    assert.equal((requests[0].init?.headers as Record<string, string>).Authorization, "Bearer t");
    assert.equal(requests[0].init?.credentials, "omit");
    return result;
  });
  assert.deepEqual(ok, { ok: true, data: { id: "abc" } });
  assert.equal(await failureCode(new Response("<html>", { status: 502 })), undefined);
  assert.equal(await failureCode(new Response(JSON.stringify({ error: 5 }))), undefined);
});

test("write failures separate nothing-changed, refused and unknown outcomes", () => {
  assert.equal(revokeDeviceFailure(403).refresh, false);
  assert.match(revokeDeviceFailure(403).message, /Only workspace owners/);
  assert.equal(revokeDeviceFailure(404).refresh, true, "a vanished device means the list is stale");
  assert.match(revokeDeviceFailure(500).message, /not revoked/);
  assert.match(unconfirmed("device").message, /may have changed/);
  assert.equal(unconfirmed("device").refresh, true);
  assert.match(unconfirmed("secret", new DOMException("t", "TimeoutError")).message, /took too long/);
  // The service answers 403 for an already revoked secret, which must not read as a role refusal.
  assert.match(secretFailure("revoke", 403, "secret_revoked").message, /already revoked/);
  assert.match(secretFailure("create", 403, "access_denied").message, /Your role/);
  assert.equal(secretFailure("rotate", 409, "revision_conflict").refresh, true);
  assert.match(secretFailure("create", 400, "invalid_input").message, /16 KiB/);
  assert.match(secretFailure("create", 501, "secret_service_not_enabled").message, /unavailable for this service/);
  assert.match(secretFailure("create", 503, "secret_unavailable").message, /Nothing was changed/);
  assert.match(projectFailure(409), /already exists/);
  assert.match(projectFailure(403), /owners and members/);
});

test("retry appears only on failures that can succeed, and loading is announced politely", () => {
  const retry = () => {};
  const loading = renderToStaticMarkup(createElement(QueryStatus, { query: { state: "loading", retry }, loading: "Loading runs…" }));
  assert.match(loading, /role="status">Loading runs…</);
  const transient = renderToStaticMarkup(createElement(QueryStatus, { query: { state: "error", message: "The service could not load this view.", retryable: true, retry }, loading: "" }));
  assert.match(transient, /role="alert">The service could not load this view\.</);
  assert.deepEqual(buttons(transient), ["Try again"]);
  const permanent = renderToStaticMarkup(createElement(QueryStatus, { query: { state: "error", message: "Secrets are unavailable for this service.", retryable: false, retry }, loading: "" }));
  assert.deepEqual(buttons(permanent), []);
});

test("a destructive confirmation names the action, starts on the safe choice and sends nothing until confirmed", () => {
  const html = renderToStaticMarkup(createElement(ConfirmAction, { prompt: "Revoke it?", confirmLabel: "Revoke device", busyLabel: "Revoking…", cancelLabel: "Keep device", pending: false, onConfirm() {}, onCancel() {} }));
  assert.deepEqual(buttons(html), ["Revoke device", "Keep device"]);
  assert.match(html, /role="group" aria-label="Revoke device"/);
  const busy = renderToStaticMarkup(createElement(ConfirmAction, { prompt: "Revoke it?", confirmLabel: "Revoke device", busyLabel: "Revoking…", cancelLabel: "Keep device", pending: true, error: "Not revoked.", onConfirm() {}, onCancel() {} }));
  assert.deepEqual(buttons(busy), ["Revoking…", "Keep device"]);
  assert.equal([...busy.matchAll(/disabled=""/g)].length, 2, "neither choice can be pressed while the request is out");
  assert.match(busy, /role="alert">Not revoked\./);
});

test("a rendering fault in one view is contained and clears when the view is reset", () => {
  assert.deepEqual(HostedErrorBoundary.getDerivedStateFromError(), { failed: true });
  assert.equal(HostedErrorBoundary.getDerivedStateFromProps({ resetKey: "a:0" }, { failed: true, resetKey: "a:0" }), null, "stays contained until the key changes");
  assert.deepEqual(HostedErrorBoundary.getDerivedStateFromProps({ resetKey: "a:1" }, { failed: true, resetKey: "a:0" }), { failed: false, resetKey: "a:1" });
  assert.match(renderToStaticMarkup(createElement(HostedErrorBoundary, { resetKey: "a", children: createElement("p", null, "fine") })), /<p>fine<\/p>/);
});

test("first-run guidance follows the role and never claims a step is done", () => {
  const owner = renderToStaticMarkup(createElement(FirstRunGuide, { role: "owner", creating: false, onCreateProject() {} }));
  assert.deepEqual(buttons(owner), ["Create the first project"]);
  assert.match(owner, /Pair a device under Runner devices/);
  const member = renderToStaticMarkup(createElement(FirstRunGuide, { role: "member", creating: false, onCreateProject() {} }));
  assert.deepEqual(buttons(member), ["Create the first project"]);
  assert.match(member, /Ask an owner to pair one/);
  const viewer = renderToStaticMarkup(createElement(FirstRunGuide, { role: "viewer", creating: false, onCreateProject() {} }));
  assert.deepEqual(buttons(viewer), [], "a viewer sees what is needed and who can do it, not a button that would be refused");
  assert.match(viewer, /read-only access/);
  assert.deepEqual(buttons(renderToStaticMarkup(createElement(FirstRunGuide, { role: "owner", creating: true, onCreateProject() {} }))), [], "no second button while the form is open");
  for (const html of [owner, member, viewer]) assert.doesNotMatch(html, /done|complete|✓/i);
  assert.match(renderToStaticMarkup(createElement(ReadOnlyNotice)), /read-only access/);
});

const secret = (patch: Partial<HostedSecret> = {}): HostedSecret => ({ id: "5b3a2d52-bd6b-4f68-8d7d-5b2c4bb0d001", tenantId: "t", workspaceId: "w", projectId: "p", name: "Model key", purpose: "model",
  currentVersion: 3, revision: 4, revokedAt: null, createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-02T10:00:00Z", ...patch });

test("secrets list metadata only, and only writers get rotate and revoke on a live secret", () => {
  const render = (value: HostedSecret, canWrite: boolean) => renderToStaticMarkup(createElement(SecretRow, { secret: value, prefix: "/hosted/v1/workspaces/w", access: access(), canWrite, report() {} }));
  const writer = render(secret(), true);
  assert.deepEqual(buttons(writer), ["Rotate", "Revoke"]);
  assert.match(writer, /aria-label="Rotate Model key"/);
  assert.match(writer, /Version 3/);
  assert.match(writer, />Model</);
  assert.doesNotMatch(writer, /<input|type="password"/, "no value field until rotation is requested");
  assert.deepEqual(buttons(render(secret(), false)), [], "a viewer sees the secret without actions that would be refused");
  const revoked = render(secret({ revokedAt: "2026-12-03T10:00:00Z" }), true);
  assert.deepEqual(buttons(revoked), [], "a revoked secret cannot be changed");
  assert.match(revoked, />Revoked</);
});

test("a device offers revoke only while it can still be revoked", () => {
  const device = (patch: Partial<HostedRunnerDevice>): HostedRunnerDevice => ({ id: "d1", label: "Build laptop", protocolVersion: 1, state: "paired", connection: "online",
    createdAt: "2026-12-01T10:00:00Z", pairedAt: "2026-12-01T10:00:00Z", lastSeenAt: null, expiresAt: "2027-12-01T10:00:00Z", revokedAt: null, ...patch });
  const render = (value: HostedRunnerDevice) => renderToStaticMarkup(createElement(DeviceRow, { device: value, prefix: "/p", access: access(), onRevoked() {}, onChanged() {} }));
  const online = render(device({}));
  assert.deepEqual(buttons(online), ["Revoke"]);
  assert.match(online, /aria-label="Revoke Build laptop"/);
  assert.deepEqual(buttons(render(device({ connection: "offline" }))), ["Revoke"]);
  assert.deepEqual(buttons(render(device({ connection: "pending", state: "pending" }))), ["Revoke"]);
  assert.deepEqual(buttons(render(device({ connection: "revoked", state: "revoked", revokedAt: "2026-12-02T10:00:00Z" }))), []);
  assert.deepEqual(buttons(render(device({ connection: "expired", state: "expired" }))), []);
});

test("publication activity shows the exact commit, links only a real pull request and names the stage", () => {
  const operation = (patch: Partial<PublicationOperation>): PublicationOperation => ({ id: "op-1", jobId: "j", projectId: "p", approvalId: "a", action: "draft-pr", stage: "pr-confirmed", revision: 1,
    candidateSha: "a".repeat(40), treeSha: "b".repeat(40), title: "Fix", body: "", target: { kind: "remote-pr" } as PublicationOperation["target"], expiresAt: "2026-12-04T12:00:00Z", ...patch });
  const html = renderToStaticMarkup(createElement(PublicationActivity, { operations: [operation({ pull: { number: 7, url: "https://github.com/o/r/pull/7" } })] }));
  assert.match(html, new RegExp(`Commit <code>${"a".repeat(40)}</code>`));
  assert.match(html, /Draft confirmed · PR #7/);
  assert.match(html, /<a href="https:\/\/github\.com\/o\/r\/pull\/7" target="_blank" rel="noopener noreferrer">Open pull request #7<\/a>/);
  const hostile = renderToStaticMarkup(createElement(PublicationActivity, { operations: [operation({ pull: { number: 8, url: "javascript:alert(1)" } })] }));
  assert.doesNotMatch(hostile, /<a /);
  const stopped = renderToStaticMarkup(createElement(PublicationActivity, { operations: [operation({ stage: "aborted", reason: "Repository grant revoked" }), operation({ id: "op-2", stage: "mystery" as PublicationOperation["stage"] })] }));
  assert.match(stopped, /Publication stopped/);
  assert.match(stopped, /Reason: Repository grant revoked/);
  assert.match(stopped, /<strong>mystery<\/strong>/, "an unknown stage is shown as received, not as undefined");
});
