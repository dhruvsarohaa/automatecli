import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { encryptSecret, decryptSecret, SECRET_VALUE_MAX_BYTES } from "../server/hosted/secrets/crypto";
import { SecretError, type EnvelopeKeyProvider, type SecretContext } from "../server/hosted/secrets/types";
import { TestEnvelopeKeyProvider } from "./fixtures/hosted-secret-keys";

const refused = (error: unknown) => error instanceof SecretError && error.code === "secret_unavailable";
const context = (): SecretContext => ({ tenantId: randomUUID(), workspaceId: randomUUID(), projectId: randomUUID(), secretId: randomUUID(), version: 1, purpose: "model" });

test("encrypted secret round trip binds scope/version/purpose and erases temporary data keys", async () => {
  const provider = new TestEnvelopeKeyProvider(), binding = context(), value = "synthetic-private-canary-αβ";
  const first = await encryptSecret(value, binding, provider), second = await encryptSecret(value, binding, provider);
  assert.notDeepEqual(first.nonce, second.nonce); assert.notDeepEqual(first.wrappedKey, second.wrappedKey); assert.notDeepEqual(first.ciphertext, second.ciphertext);
  assert.ok(!Buffer.from(first.ciphertext).includes(Buffer.from(value)));
  assert.equal(await decryptSecret(first, binding, provider), value);
  assert.ok([...provider.issuedPlaintextKeys, ...provider.unwrappedPlaintextKeys].every(key => key.every(byte => byte === 0)));
  for (const changed of ["tenantId", "workspaceId", "projectId", "secretId"] as const) await assert.rejects(decryptSecret(first, { ...binding, [changed]: randomUUID() }, provider), refused);
  await assert.rejects(decryptSecret(first, { ...binding, version: 2 }, provider), refused);
  await assert.rejects(decryptSecret(first, { ...binding, purpose: "check" }, provider), refused);
});

test("ciphertext, nonce, tag, wrapped key and key identity substitution fail closed", async () => {
  const binding = context(), provider = new TestEnvelopeKeyProvider(), envelope = await encryptSecret("only-this-context", binding, provider);
  for (const field of ["ciphertext", "nonce", "tag", "wrappedKey"] as const) {
    const corrupted = Buffer.from(envelope[field]); corrupted[0] ^= 1;
    await assert.rejects(decryptSecret({ ...envelope, [field]: corrupted }, binding, provider), refused);
  }
  await assert.rejects(decryptSecret({ ...envelope, keyId: "another-key" }, binding, provider), refused);
  await assert.rejects(decryptSecret(envelope, binding, new TestEnvelopeKeyProvider()), refused);
  await assert.rejects(decryptSecret({ ...envelope, algorithm: "unsupported" as never }, binding, provider), refused);
});

test("secret values reject invalid UTF-8, NUL, empty and oversized data before provider access", async () => {
  const provider = new TestEnvelopeKeyProvider();
  for (const value of ["", "contains\0nul", "\ud800", "a".repeat(SECRET_VALUE_MAX_BYTES + 1), "α".repeat(SECRET_VALUE_MAX_BYTES / 2 + 1)]) {
    await assert.rejects(encryptSecret(value, context(), provider), error => error instanceof SecretError && error.code === "invalid_input");
  }
  assert.equal(provider.issuedPlaintextKeys.length, 0);
});

test("provider errors and malformed keys expose only generic errors without causes", async () => {
  const canary = "secret-provider-error-must-not-escape", binding = context();
  const broken: EnvelopeKeyProvider = { async createDataKey() { throw Error(canary); }, async unwrapDataKey() { throw Error(canary); } };
  await assert.rejects(encryptSecret(canary, binding, broken), error => { assert.ok(refused(error)); assert.ok(!String(error).includes(canary)); assert.equal((error as Error).cause, undefined); return true; });
  const malformed: EnvelopeKeyProvider = { async createDataKey() { return { keyId: "fixture", plaintextKey: canary as never, wrappedKey: Buffer.from("wrapped") }; }, async unwrapDataKey() { return Buffer.alloc(31); } };
  await assert.rejects(encryptSecret(canary, binding, malformed), refused);
  const good = new TestEnvelopeKeyProvider(), envelope = await encryptSecret(canary, binding, good);
  await assert.rejects(decryptSecret(envelope, binding, broken), refused); await assert.rejects(decryptSecret(envelope, binding, malformed), refused);
});

test("key-provider deadlines abort access and erase plaintext returned after timeout", async () => {
  const good = new TestEnvelopeKeyProvider(), binding = context(); let lateKey: Uint8Array | undefined, aborted = false;
  const slow: EnvelopeKeyProvider = { async createDataKey(ctx, signal) { signal.addEventListener("abort", () => { aborted = true; }, { once: true }); await delay(30); const result = await good.createDataKey(ctx, new AbortController().signal); lateKey = result.plaintextKey; return result; }, unwrapDataKey: good.unwrapDataKey.bind(good) };
  await assert.rejects(encryptSecret("bounded-provider-call", binding, slow, 10), refused); assert.equal(aborted, true);
  await delay(40); assert.ok(lateKey); assert.ok(lateKey.every(byte => byte === 0));
});
