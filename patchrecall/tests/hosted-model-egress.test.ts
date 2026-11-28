import test from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { syncBuiltinESMExports } from "node:module";
import { HostedModelClient, HostedModelError, HostedModelRouteRegistry, hostedModelSecretBridge, isPublicModelAddress, pinnedHttpsModelTransport,
  type HostedModelRouteInput, type ModelAddress, type ModelTransportResponse, type PinnedModelRequest } from "../server/hosted/models";
import { protocolDigest, type JobEnvelope } from "../server/protocol";
import { buildJobTemplate } from "./fixtures/hosted-jobs";

const scope = { tenantId: "tenant", workspaceId: "workspace", projectId: "project", runId: "run", attemptId: "attempt" };
const route: HostedModelRouteInput = { id: "fixture", provider: "compatible", endpoint: "https://models.example.test:8443/v1/chat/completions", model: "fixture-model", modelVersion: "fixture-1" };
const input = { routeId: route.id, scope, prompt: "Synthetic input; no actual inference." };
const canary = "CANARY_MODEL_SECRET_abc123";
const good = { choices: [{ message: { content: "Synthetic answer." }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } };
function response(data: unknown = good, options: { status?: number; headers?: Record<string, string>; chunks?: readonly Uint8Array[] } = {}): ModelTransportResponse {
  const body = Buffer.from(JSON.stringify(data));
  return { status: options.status ?? 200, headers: { "content-type": "application/json", ...(options.headers ?? {}) },
    body: (async function* () { for (const chunk of options.chunks ?? [body]) yield chunk; })() };
}
const rejects = (code: HostedModelError["code"]) => (error: unknown) => error instanceof HostedModelError && error.code === code && !String(error.stack).includes(canary);
function clientFixture(overrides: Partial<HostedModelRouteInput> = {}) {
  const sent: PinnedModelRequest[] = [], lookedUp: string[] = [];
  const options = {
    lookup: async (hostname: string): Promise<readonly ModelAddress[]> => { lookedUp.push(hostname); return [{ address: "8.8.8.8", family: 4 }]; },
    testTransport: async (request: PinnedModelRequest) => { sent.push(request); return response(); },
  };
  const registry = new HostedModelRouteRegistry([{ ...route, ...overrides }]);
  return { registry, sent, lookedUp, options, client: new HostedModelClient(registry, options) };
}

test("an empty operator registry cannot start model calls or choose a fallback", async () => {
  let called = false;
  const client = new HostedModelClient(undefined, { lookup: async () => { called = true; return []; }, testTransport: async () => { called = true; return response(); } });
  await assert.rejects(client.generate(input), rejects("route_denied")); assert.equal(called, false);
});

for (const endpoint of [
  "http://models.example.test/v1/chat/completions", "https://localhost/v1/chat/completions", "https://host.local/v1/chat/completions", "https://host.internal/v1/chat/completions",
  "https://127.0.0.1/v1/chat/completions", "https://[::1]/v1/chat/completions", "https://8.8.8.8/v1/chat/completions",
  `https://${canary}@models.example.test/v1/chat/completions`, `https://models.example.test/v1/chat/completions?key=${canary}`, `https://models.example.test/v1/chat/completions#${canary}`,
  "https://models.example.test/v1/../chat/completions", "https://models.example.test/v1/%2e%2e/chat/completions", "https://models.example.test/v1/%0d%0a/header",
  "https://models.example.test", "https://models.example.test./v1/chat/completions", "https://*.example.test/v1/chat/completions",
  "https://@models.example.test/v1/chat/completions", "https://models.\texample.test/v1/chat/completions",
]) test(`operator model endpoint refuses unsafe form ${endpoint.replaceAll(canary, "redacted")}`, () => {
  assert.throws(() => new HostedModelRouteRegistry([{ ...route, endpoint }]), rejects("route_denied"));
});

const privateAddresses = ["0.0.0.0", "0.1.2.3", "10.1.2.3", "100.64.0.1", "100.127.255.254", "127.1.2.3", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.88.99.1", "192.168.1.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.0.0.1", "255.255.255.255",
  "::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "0:0:0:0:0:ffff:0808:0808", "64:ff9b::808:808", "100::1", "fc00::1", "fd00::1", "fe80::1", "fe80::1%eth0", "ff02::1", "2001::1", "2001:2::1", "2001:20::1", "2001:db8::1", "2002:0808:0808::1", "3ffe::1", "3fff::1", "5f00::1", "not-an-ip"];
for (const address of privateAddresses) test(`model egress denies private/special address ${address}`, async () => {
  assert.equal(isPublicModelAddress(address), false);
  const f = clientFixture(); f.options.lookup = async () => [{ address, family: address.includes(":") ? 6 : 4 }];
  await assert.rejects(f.client.generate(input), rejects("address_denied")); assert.equal(f.sent.length, 0);
});
test("public IPv4/IPv6 addresses retain exact host, port, path and request bounds", async () => {
  for (const address of ["8.8.8.8", "1.1.1.1", "100.63.255.255", "172.32.0.1", "2001:4860:4860::8888", "2606:4700:4700::1111"]) assert.equal(isPublicModelAddress(address), true, address);
  const f = clientFixture(); f.options.lookup = async () => [{ address: "2606:4700:4700::1111", family: 6 }];
  const result = await f.client.generate(input), sent = f.sent[0];
  assert.equal(result.text, good.choices[0].message.content); assert.deepEqual(result.usage, { status: "reported", inputTokens: 12, outputTokens: 3 });
  assert.equal(sent.hostname, "models.example.test"); assert.equal(sent.host, "models.example.test:8443"); assert.equal(sent.port, 8443); assert.equal(sent.path, "/v1/chat/completions");
  assert.equal(sent.address, "2606:4700:4700::1111"); assert.equal(sent.family, 6); assert.equal(sent.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(Buffer.from(sent.body).toString()), { model: "fixture-model", messages: [{ role: "user", content: input.prompt }], max_tokens: 1024, stream: false });
});
test("any private DNS answer refuses the whole route before secret resolution", async () => {
  const f = clientFixture({ secret: { id: "model-secret", version: 1, purpose: "model" } });
  f.options.lookup = async () => [{ address: "8.8.8.8", family: 4 }, { address: "169.254.169.254", family: 4 }];
  let resolved = 0;
  const client = new HostedModelClient(f.registry, { ...f.options, secrets: { resolve: async () => { resolved++; return canary; } } });
  await assert.rejects(client.generate(input), rejects("address_denied")); assert.equal(f.sent.length, 0); assert.equal(resolved, 0);
});
test("empty, oversized and inconsistent DNS records are refused", async () => {
  for (const answers of [[], Array(33).fill({ address: "8.8.8.8", family: 4 }), [{ address: "8.8.8.8", family: 6 }]] as ModelAddress[][]) {
    const f = clientFixture(); f.options.lookup = async () => answers;
    await assert.rejects(f.client.generate(input), rejects("address_denied")); assert.equal(f.sent.length, 0);
  }
});
test("DNS rebinding cannot replace the validated numeric transport destination", async () => {
  const f = clientFixture({ secret: { id: "model-secret", version: 1, purpose: "model" } });
  const answer = { address: "8.8.8.8", family: 4 as const }; let lookups = 0;
  const client = new HostedModelClient(f.registry, { ...f.options, lookup: async () => { lookups++; return [answer]; }, secrets: { resolve: async request => {
    assert.deepEqual(request, { scope, routeId: "fixture", provider: "compatible", reference: { id: "model-secret", version: 1, purpose: "model" } });
    answer.address = "127.0.0.1"; return canary;
  } } });
  await client.generate(input); assert.equal(lookups, 1); assert.equal(f.sent[0].address, "8.8.8.8"); assert.equal(f.sent[0].headers.Authorization, `Bearer ${canary}`);
});
test("operator registry snapshots are immutable and cannot be changed by caller-owned objects", async () => {
  const mutable = { ...route, secret: { id: "model-secret", version: 1, purpose: "model" as const } }, registry = new HostedModelRouteRegistry([mutable]);
  mutable.endpoint = "https://evil.example.test/other"; mutable.model = "other"; mutable.secret.id = "other";
  const approved = registry.get("fixture"); assert.equal(approved.hostname, "models.example.test"); assert.equal(approved.model, "fixture-model"); assert.equal(approved.secret?.id, "model-secret");
  assert.equal(Object.isFrozen(approved), true); assert.equal(Object.isFrozen(approved.secret), true);
  assert.throws(() => new HostedModelRouteRegistry([route, route]), rejects("route_denied"));
  assert.throws(() => new HostedModelRouteRegistry([{ ...route, secret: { id: "repository-secret", version: 1, purpose: "repository" } }]), rejects("route_denied"));
});
test("model credentials are fresh, scoped and resolved after DNS rather than cached or inherited", async () => {
  const f = clientFixture({ secret: { id: "model-secret", version: 2, purpose: "model" } }); let revoked = false, resolutions = 0;
  const client = new HostedModelClient(f.registry, { ...f.options, secrets: hostedModelSecretBridge(request => {
    assert.equal(request.reference.version, 2); assert.equal(request.reference.purpose, "model"); assert.equal(request.routeId, "fixture");
    return { resolve: async reference => { assert.equal(reference, "model-secret"); resolutions++; return revoked ? undefined : canary; } };
  }) });
  await client.generate(input); revoked = true;
  await assert.rejects(client.generate(input), rejects("secret_unavailable")); assert.equal(resolutions, 2); assert.equal(f.sent.length, 1);
  const missing = new HostedModelClient(f.registry, f.options); await assert.rejects(missing.generate(input), rejects("secret_unavailable"));
});
test("revocation during DNS waits blocks the later credential call before transmission", async () => {
  const f = clientFixture({ secret: { id: "model-secret", version: 1, purpose: "model" } }); let revoked = false;
  const client = new HostedModelClient(f.registry, { ...f.options, lookup: async () => { revoked = true; return [{ address: "8.8.8.8", family: 4 }]; }, secrets: { resolve: async () => revoked ? undefined : canary } });
  await assert.rejects(client.generate(input), rejects("secret_unavailable")); assert.equal(f.sent.length, 0);
});
for (const secret of [undefined, "", "line\r\nheader", "contains space", "x".repeat(8193), "nonasciié"]) test(`invalid scoped model credential ${secret === undefined ? "missing" : Buffer.byteLength(secret)} is refused`, async () => {
  const f = clientFixture({ secret: { id: "model-secret", version: 1, purpose: "model" } });
  const client = new HostedModelClient(f.registry, { ...f.options, secrets: { resolve: async () => secret } });
  await assert.rejects(client.generate(input), rejects("secret_unavailable")); assert.equal(f.sent.length, 0);
});
test("unknown or malformed usage remains unknown while real zero usage remains reported", async () => {
  for (const usage of [undefined, {}, { prompt_tokens: 1 }, { prompt_tokens: -1, completion_tokens: 1 }, { prompt_tokens: 1.5, completion_tokens: 2 }, { prompt_tokens: 1, completion_tokens: 2, total_tokens: 7 }]) {
    const f = clientFixture(); f.options.testTransport = async () => response({ ...good, usage });
    assert.deepEqual((await f.client.generate(input)).usage, { status: "unknown" });
  }
  const f = clientFixture(); f.options.testTransport = async () => response({ ...good, usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } });
  assert.deepEqual((await f.client.generate(input)).usage, { status: "reported", inputTokens: 0, outputTokens: 0 });
});
test("redirects and provider failures are bounded without reading or exposing provider bodies", async () => {
  for (const status of [301, 302, 303, 307, 308, 401, 429, 500]) {
    const f = clientFixture(); let reads = 0;
    f.options.testTransport = async () => ({ status, headers: { location: `http://127.0.0.1/${canary}` }, body: (async function* () { reads++; yield Buffer.from(canary); })() });
    await assert.rejects(f.client.generate(input), rejects(status < 400 ? "redirect_denied" : "provider_unavailable")); assert.equal(reads, 0); assert.equal(f.sent.length, 0);
  }
});
test("response bounds cover content length, chunked overflow, missing bytes and invalid JSON", async () => {
  const cases = [
    { data: good, headers: { "content-length": "10000" }, code: "response_too_large" },
    { data: good, chunks: [Buffer.alloc(300), Buffer.alloc(300)], code: "response_too_large" },
    { data: good, headers: { "content-length": "400" }, code: "response_invalid" },
    { data: good, chunks: [Buffer.from("not-json-" + canary)], code: "response_invalid" },
    { data: good, chunks: [Buffer.concat([Buffer.from('{"invalid":"'), Buffer.from([255]), Buffer.from('"}')])], code: "response_invalid" },
    { data: good, headers: { "content-encoding": "gzip" }, code: "response_invalid" },
    { data: good, headers: { "content-type": "text/html" }, code: "response_invalid" },
  ] as const;
  for (const item of cases) {
    const f = clientFixture({ maxResponseBytes: 512 }); f.options.testTransport = async () => response(item.data, item);
    await assert.rejects(f.client.generate(input), rejects(item.code));
  }
});
test("truncated, absent and secret-echoing completions are refused", async () => {
  for (const data of [{ choices: [{ message: { content: "Partial." }, finish_reason: "length" }] }, { choices: [] }, { choices: [{ message: { content: " " }, finish_reason: "stop" }] }, { choices: [{ message: { content: canary }, finish_reason: "stop" }] }]) {
    const f = clientFixture({ secret: { id: "model-secret", version: 1, purpose: "model" } });
    const client = new HostedModelClient(f.registry, { ...f.options, secrets: { resolve: async () => canary }, testTransport: async () => response(data) });
    await assert.rejects(client.generate(input), rejects("response_invalid"));
  }
});
test("raw endpoint/header/secret/artifact overrides and over-budget inputs are rejected", async () => {
  const f = clientFixture({ maxRequestBytes: 512, maxOutputTokens: 10 });
  for (const override of [{ endpoint: "http://127.0.0.1" }, { headers: { Authorization: canary } }, { secretReferences: [] }, { inputArtifacts: [] }, { prompt: "x".repeat(1000) }, { maxOutputTokens: 11 }]) await assert.rejects(f.client.generate({ ...input, ...override } as never), rejects("request_invalid"));
  assert.equal(f.lookedUp.length, 0); assert.equal(f.sent.length, 0);
});
test("DNS/provider/credential exceptions redact URLs, secret values and original causes", async () => {
  const f = clientFixture();
  const error = Error(`private provider URL https://${canary}@internal.local/secret`);
  for (const options of [{ lookup: async () => { throw error; }, testTransport: f.options.testTransport }, { lookup: f.options.lookup, testTransport: async () => { throw error; } }]) {
    const client = new HostedModelClient(f.registry, options);
    await assert.rejects(client.generate(input), rejects("provider_unavailable"));
  }
  const secured = clientFixture({ secret: { id: "model-secret", version: 1, purpose: "model" } });
  await assert.rejects(new HostedModelClient(secured.registry, { ...secured.options, secrets: { resolve: async () => { throw error; } } }).generate(input), rejects("secret_unavailable"));
});
test("abort and total timeout bound DNS and transport even when injected implementations ignore signals", async () => {
  const f = clientFixture({ timeoutMilliseconds: 100 });
  for (const options of [{ lookup: async () => new Promise<ModelAddress[]>(() => {}), testTransport: f.options.testTransport }, { lookup: f.options.lookup, testTransport: async () => new Promise<ModelTransportResponse>(() => {}) }]) await assert.rejects(new HostedModelClient(f.registry, options).generate(input), rejects("request_aborted"));
  const controller = new AbortController(); controller.abort(Error(canary));
  await assert.rejects(f.client.generate({ ...input, signal: controller.signal }), rejects("request_aborted")); assert.equal(f.sent.length, 0);
});
test("legacy model port binding cannot redirect to customer localhost or inherit its credential callback", async () => {
  const f = clientFixture(), bound = f.client.boundModelClient("fixture", scope); let resolved = false;
  const text = await bound.generate({ model: "ollama/local", codingConnection: { baseUrl: "http://127.0.0.1:11434" } } as never, input.prompt, undefined, { resolveSecret: async () => { resolved = true; return canary; } });
  assert.equal(text, good.choices[0].message.content); assert.equal(resolved, false); assert.equal(f.sent[0].hostname, "models.example.test"); assert.equal(f.sent[0].headers.Authorization, undefined);
});
test("hosted model admission refuses local aliases, secrets and input artifacts until explicit future policy", () => {
  const f = clientFixture(), template = buildJobTemplate({ tenantId: "tenant", workspaceId: "workspace", projectId: "project" });
  assert.throws(() => f.registry.forJob(template.job), rejects("admission_denied"));
  const cloud = structuredClone(template.job);
  cloud.assignment.mode = "cloud"; cloud.snapshot.source = { kind: "remote", provider: "github", repositoryId: "repository", grantId: "grant" };
  cloud.policy.sourceSharing = "approved-source"; cloud.settings.modelRoute = { id: "fixture", provider: "compatible", model: "fixture-model", modelVersion: "fixture-1" };
  cloud.settingsDigest = protocolDigest(cloud.settings);
  assert.equal(f.registry.forJob(cloud).id, "fixture");
  for (const patch of [
    { secretReferences: [{ id: "model-secret", version: 1, purpose: "model" }] },
    { inputArtifacts: [{ id: "source", objectKey: "blob/source", bytes: 1, sha256: "a".repeat(64), role: "source-snapshot", mediaType: "application/octet-stream" }] },
    { policy: { ...cloud.policy, sourceSharing: "metadata-only" } },
    { settings: { ...cloud.settings, modelRoute: { ...cloud.settings.modelRoute, modelVersion: "changed" } } },
  ]) assert.throws(() => f.registry.forJob({ ...cloud, ...patch } as JobEnvelope), rejects("admission_denied"));
});
test("native transport pins the validated address with original-host TLS and never uses global fetch", async () => {
  const originalRequest = https.request, originalFetch = globalThis.fetch;
  let captured: https.RequestOptions | undefined, sent: Buffer | undefined, fetched = false, transportCalls = 0;
  try {
    globalThis.fetch = async () => { fetched = true; throw Error("Unexpected global fetch."); };
    https.request = ((options: https.RequestOptions, callback: (response: unknown) => void) => {
      captured = options;
      transportCalls++;
      const emitter = new EventEmitter() as EventEmitter & { end(body: Uint8Array): void };
      emitter.end = body => { sent = Buffer.from(body); const stream = Readable.from([Buffer.from(JSON.stringify(good))]); callback(Object.assign(stream, { statusCode: 200, headers: { "content-type": "application/json" } })); };
      return emitter;
    }) as typeof https.request;
    syncBuiltinESMExports();
    const f = clientFixture();
    const denied = new HostedModelClient(f.registry, { lookup: f.options.lookup });
    await assert.rejects(denied.generate(input), rejects("metering_unavailable"));
    assert.equal(transportCalls, 0);
    let started = 0, reported = 0;
    const client = new HostedModelClient(f.registry, { lookup: f.options.lookup, meter: { async start(scope, route) {
      assert.equal(transportCalls, 0);
      assert.equal(scope.attemptId, input.scope.attemptId);
      assert.equal(route.id, input.routeId);
      started++;
      return { async report() { reported++; } };
    } } });
    await client.generate(input);
    assert.deepEqual([started, reported], [1, 1]);
    assert.equal(captured?.hostname, "8.8.8.8"); assert.equal(captured?.servername, "models.example.test"); assert.equal(captured?.rejectUnauthorized, true); assert.equal(captured?.agent, false);
    assert.equal(captured?.port, 8443); assert.equal(captured?.path, "/v1/chat/completions"); assert.equal((captured?.headers as Record<string, string>).Host, "models.example.test:8443");
    assert.equal(captured?.maxHeaderSize, 16_384); assert.ok(sent); assert.equal(fetched, false);
    await assert.rejects(pinnedHttpsModelTransport({ hostname: "models.example.test", host: "models.example.test:8443", port: 8443, path: "/v1/chat/completions", address: "127.0.0.1", family: 4, headers: {}, body: Buffer.from("{}"), maxResponseBytes: 512, signal: new AbortController().signal }), rejects("address_denied"));
    https.request = (() => { throw Error(canary); }) as typeof https.request; syncBuiltinESMExports();
    await assert.rejects(pinnedHttpsModelTransport({ hostname: "models.example.test", host: "models.example.test:8443", port: 8443, path: "/v1/chat/completions", address: "8.8.8.8", family: 4, headers: {}, body: Buffer.from("{}"), maxResponseBytes: 512, signal: new AbortController().signal }), rejects("provider_unavailable"));
  } finally { https.request = originalRequest; globalThis.fetch = originalFetch; syncBuiltinESMExports(); }
});

test("model transport refuses a denied charge and settles provider-reported usage after dispatch", async () => {
  const f = clientFixture();
  const denied = new HostedModelClient(f.registry, { ...f.options, meter: { async start() { throw Error(canary); } } });
  await assert.rejects(denied.generate(input), rejects("metering_unavailable"));
  assert.equal(f.sent.length, 0);
  const usage: unknown[] = [];
  let starts = 0;
  const meter = { async start() { starts++; return { async report(value: unknown) { usage.push(value); } }; } };
  const lost = new HostedModelClient(f.registry, { ...f.options, meter, testTransport: async () => { throw Error(canary); } });
  await assert.rejects(lost.generate(input), rejects("provider_unavailable"));
  assert.equal(starts, 1);
  assert.deepEqual(usage, []);
  const incomplete = new HostedModelClient(f.registry, { ...f.options, meter, testTransport: async () => response({ ...good, choices: [] }) });
  await assert.rejects(incomplete.generate(input), rejects("response_invalid"));
  assert.equal(starts, 2);
  assert.deepEqual(usage, [{ status: "reported", inputTokens: good.usage.prompt_tokens, outputTokens: good.usage.completion_tokens }]);
});

test("model calls report route, outcome and latency without scope, prompt, credential or provider data", async () => {
  const timings: unknown[] = [];
  const f = clientFixture({ secret: { id: "model-secret", version: 1, purpose: "model" } });
  let reply = () => response();
  const client = new HostedModelClient(f.registry, { ...f.options, secrets: { resolve: async () => canary }, observe: timing => timings.push(timing),
    testTransport: async request => { f.sent.push(request); await new Promise(resolve => setTimeout(resolve, 20)); return reply(); } });
  await client.generate(input);
  reply = () => response({ error: "synthetic" }, { status: 503 });
  await assert.rejects(client.generate(input), rejects("provider_unavailable"));
  reply = () => response({ choices: [] });
  await assert.rejects(client.generate(input), rejects("response_invalid"));
  assert.equal(timings.length, 3);
  assert.deepEqual(timings.map(timing => { const { durationMs: _d, providerMs: _p, ...rest } = timing as Record<string, unknown>; return rest; }), [
    { routeId: route.id, outcome: "ok" }, { routeId: route.id, outcome: "provider_unavailable" }, { routeId: route.id, outcome: "response_invalid" }]);
  for (const timing of timings as { durationMs: number; providerMs: number }[]) {
    assert.ok(Number.isInteger(timing.providerMs) && timing.providerMs >= 15);
    assert.ok(Number.isInteger(timing.durationMs) && timing.durationMs >= timing.providerMs);
  }
  const recorded = JSON.stringify(timings);
  for (const value of [canary, input.prompt, scope.tenantId, scope.workspaceId, "models.example.test", "8.8.8.8", "Synthetic answer"]) assert.ok(!recorded.includes(value), value);

  const failing = new HostedModelClient(f.registry, { ...f.options, secrets: { resolve: async () => canary }, observe: () => { throw new Error("telemetry sink failed"); } });
  assert.equal((await failing.generate({ ...input, routeId: route.id })).text, "Synthetic answer.");
  const unreachable: unknown[] = [];
  const denied = new HostedModelClient(f.registry, { ...f.options, secrets: { resolve: async () => canary }, lookup: async () => [{ address: "127.0.0.1", family: 4 }], observe: timing => unreachable.push(timing) });
  await assert.rejects(denied.generate(input), rejects("address_denied"));
  assert.deepEqual(Object.keys(unreachable[0] as object).sort(), ["durationMs", "outcome", "routeId"]);
});
