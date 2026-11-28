import type { AuthPrincipal } from "../auth/types";
import type { SecretResolver } from "../../ports";

export type SecretPurpose = "model" | "repository" | "check";
export type SecretContext = Readonly<{ tenantId: string; workspaceId: string; projectId: string; secretId: string; version: number; purpose: SecretPurpose }>;
/** Returned data keys are temporary, dedicated copies. The encryption adapter erases them after use. */
export interface EnvelopeKeyProvider {
  createDataKey(context: SecretContext, signal: AbortSignal): Promise<{ keyId: string; plaintextKey: Uint8Array; wrappedKey: Uint8Array }>;
  unwrapDataKey(keyId: string, wrappedKey: Uint8Array, context: SecretContext, signal: AbortSignal): Promise<Uint8Array>;
}
export type SecretEnvelope = Readonly<{ algorithm: "aes-256-gcm-v1"; keyId: string; wrappedKey: Uint8Array; nonce: Uint8Array; tag: Uint8Array; ciphertext: Uint8Array }>;
export type HostedSecret = Readonly<{ id: string; tenantId: string; workspaceId: string; projectId: string; name: string; purpose: SecretPurpose; currentVersion: number; revision: number; revokedAt: string | null; createdAt: string; updatedAt: string }>;
export type CreateSecretInput = { projectId: string; name: string; purpose: SecretPurpose; value: string };
export type RotateSecretInput = { expectedRevision: number; value: string };
/** Grants are supplied by a trusted consumer, never by an executor event or public resolution route. */
export type SecretConsumerGrant = Readonly<{ reference: string; secretId: string; version: number }>;
export interface HostedSecretService {
  assertServiceRole(): Promise<void>;
  list(principal: AuthPrincipal, workspaceId: string, projectId?: string): Promise<HostedSecret[]>;
  create(principal: AuthPrincipal, workspaceId: string, input: CreateSecretInput): Promise<HostedSecret>;
  get(principal: AuthPrincipal, workspaceId: string, secretId: string): Promise<HostedSecret>;
  rotate(principal: AuthPrincipal, workspaceId: string, secretId: string, input: RotateSecretInput): Promise<HostedSecret>;
  revoke(principal: AuthPrincipal, workspaceId: string, secretId: string, expectedRevision: number): Promise<HostedSecret>;
  boundResolver(principal: AuthPrincipal, workspaceId: string, projectId: string, purpose: SecretPurpose, grants: readonly SecretConsumerGrant[]): SecretResolver;
}
export type SecretErrorCode = "invalid_input" | "access_denied" | "not_found" | "revision_conflict" | "secret_revoked" | "secret_unavailable";
export class SecretError extends Error {
  constructor(readonly code: SecretErrorCode) { super(`Secret operation refused: ${code}.`); this.name = "SecretError"; }
}
