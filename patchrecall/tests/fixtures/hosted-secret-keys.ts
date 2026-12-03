import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { EnvelopeKeyProvider, SecretContext } from "../../server/hosted/secrets/types";

/** Ephemeral native-crypto fixture only: not an installed/persistent key provider. */
export class TestEnvelopeKeyProvider implements EnvelopeKeyProvider {
  readonly issuedPlaintextKeys: Uint8Array[] = [];
  readonly unwrappedPlaintextKeys: Uint8Array[] = [];
  constructor(private readonly wrappingKey = randomBytes(32), readonly keyId = "ephemeral-test-key") {}
  private context(context: SecretContext) { return Buffer.from(JSON.stringify([context.tenantId, context.workspaceId, context.projectId, context.secretId, context.version, context.purpose])); }
  async createDataKey(context: SecretContext, signal: AbortSignal) {
    signal.throwIfAborted(); const plaintextKey = randomBytes(32), nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.wrappingKey, nonce);
    cipher.setAAD(this.context(context)); const ciphertext = Buffer.concat([cipher.update(plaintextKey), cipher.final()]);
    this.issuedPlaintextKeys.push(plaintextKey);
    return { keyId: this.keyId, plaintextKey, wrappedKey: Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]) };
  }
  async unwrapDataKey(keyId: string, wrappedKey: Uint8Array, context: SecretContext, signal: AbortSignal) {
    signal.throwIfAborted(); if (keyId !== this.keyId) throw Error("Test provider does not have this key.");
    const wrapped = Buffer.from(wrappedKey); if (wrapped.length !== 60) throw Error("Invalid test wrapped key.");
    const decipher = createDecipheriv("aes-256-gcm", this.wrappingKey, wrapped.subarray(0, 12)); decipher.setAAD(this.context(context)); decipher.setAuthTag(wrapped.subarray(12, 28));
    const plaintext = Buffer.concat([decipher.update(wrapped.subarray(28)), decipher.final()]); this.unwrappedPlaintextKeys.push(plaintext); return plaintext;
  }
  close() { this.wrappingKey.fill(0); for (const key of [...this.issuedPlaintextKeys, ...this.unwrappedPlaintextKeys]) key.fill(0); }
}
