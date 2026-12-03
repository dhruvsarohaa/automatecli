import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { SecretError, type EnvelopeKeyProvider, type SecretContext, type SecretEnvelope } from "./types";

export const SECRET_VALUE_MAX_BYTES = 16_384;
const identifier = z.uuid();
const contextSchema = z.strictObject({ tenantId: identifier, workspaceId: identifier, projectId: identifier, secretId: identifier,
  version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), purpose: z.enum(["model", "repository", "check"]) });
export function validatedSecretContext(value: SecretContext): SecretContext {
  const parsed = contextSchema.safeParse(value); if (!parsed.success) throw new SecretError("invalid_input"); return Object.freeze(parsed.data);
}
export function validateSecretValue(value: string): string {
  if (typeof value !== "string" || !value.length || Buffer.byteLength(value, "utf8") > SECRET_VALUE_MAX_BYTES || value.includes("\0")) throw new SecretError("invalid_input");
  // Round trips through UTF-8 must preserve the exact credential; refuse lone surrogates.
  if (Buffer.from(value, "utf8").toString("utf8") !== value) throw new SecretError("invalid_input");
  return value;
}
function aad(context: SecretContext): Buffer { return Buffer.from(JSON.stringify(["automatecli-secret-v1", context.tenantId, context.workspaceId, context.projectId, context.secretId, context.version, context.purpose])); }
function keyId(value: string) { if (typeof value !== "string" || !value.length || Buffer.byteLength(value) > 1024 || /[\x00-\x1f\x7f]/.test(value)) throw new SecretError("secret_unavailable"); return value; }
function bytes(value: Uint8Array, min: number, max = min): Buffer {
  if (!(value instanceof Uint8Array) || value.byteLength < min || value.byteLength > max) throw new SecretError("secret_unavailable"); return Buffer.from(value);
}
function erase(value: unknown) { if (value instanceof Uint8Array) value.fill(0); }
/** Providers are bounded independently of SQL timeouts; late returned plaintext keys are also erased. */
async function providerCall<T>(operation: (signal: AbortSignal) => Promise<T>, eraseLate: (value: T) => void, timeoutMilliseconds: number): Promise<T> {
  if (!Number.isInteger(timeoutMilliseconds) || timeoutMilliseconds < 10 || timeoutMilliseconds > 10_000) throw new SecretError("invalid_input");
  const controller = new AbortController(); let timedOut = false, timer: ReturnType<typeof setTimeout> | undefined;
  const pending = Promise.resolve().then(() => operation(controller.signal));
  void pending.then(value => { if (timedOut) eraseLate(value); }, () => {});
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => { timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new SecretError("secret_unavailable")); }, timeoutMilliseconds); })]);
  } catch { throw new SecretError("secret_unavailable"); }
  finally { if (timer) clearTimeout(timer); }
}
export async function encryptSecret(value: string, contextValue: SecretContext, provider: EnvelopeKeyProvider, timeoutMilliseconds = 5000): Promise<SecretEnvelope> {
  const context = validatedSecretContext(contextValue), plaintext = Buffer.from(validateSecretValue(value));
  let provided: Awaited<ReturnType<EnvelopeKeyProvider["createDataKey"]>> | undefined, key: Buffer | undefined;
  try {
    provided = await providerCall(signal => provider.createDataKey(context, signal), result => erase(result?.plaintextKey), timeoutMilliseconds);
    key = bytes(provided.plaintextKey, 32); const wrappedKey = bytes(provided.wrappedKey, 1, 65536), nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(context)); const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { algorithm: "aes-256-gcm-v1", keyId: keyId(provided.keyId), wrappedKey, nonce, tag: cipher.getAuthTag(), ciphertext };
  } catch { throw new SecretError("secret_unavailable"); }
  finally { plaintext.fill(0); key?.fill(0); erase(provided?.plaintextKey); }
}
export async function decryptSecret(envelope: SecretEnvelope, contextValue: SecretContext, provider: EnvelopeKeyProvider, timeoutMilliseconds = 5000): Promise<string> {
  const context = validatedSecretContext(contextValue); let provided: Uint8Array | undefined, key: Buffer | undefined, plaintext: Buffer | undefined;
  try {
    if (envelope.algorithm !== "aes-256-gcm-v1") throw new SecretError("secret_unavailable");
    const wrapped = bytes(envelope.wrappedKey, 1, 65536), nonce = bytes(envelope.nonce, 12), tag = bytes(envelope.tag, 16), ciphertext = bytes(envelope.ciphertext, 1, SECRET_VALUE_MAX_BYTES);
    provided = await providerCall(signal => provider.unwrapDataKey(keyId(envelope.keyId), wrapped, context, signal), erase, timeoutMilliseconds);
    key = bytes(provided, 32); const decipher = createDecipheriv("aes-256-gcm", key, nonce); decipher.setAAD(aad(context)); decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]); return validateSecretValue(plaintext.toString("utf8"));
  } catch { throw new SecretError("secret_unavailable"); }
  finally { plaintext?.fill(0); key?.fill(0); erase(provided); }
}
