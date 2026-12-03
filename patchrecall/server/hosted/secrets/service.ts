import { randomUUID } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";
import type { AuthPrincipal } from "../auth/types";
import { assertSensitiveRole, runSensitiveTransaction } from "../sensitive-transaction";
import type { WorkspaceScope } from "../../persistence/postgres/types";
import type { SecretResolver } from "../../ports";
import { decryptSecret, encryptSecret, validateSecretValue } from "./crypto";
import { SecretError, type HostedSecretService, type HostedSecret, type CreateSecretInput, type RotateSecretInput, type EnvelopeKeyProvider, type SecretContext, type SecretConsumerGrant, type SecretPurpose, type SecretEnvelope } from "./types";

const id = z.uuid(), revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1), version = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const purposeSchema = z.enum(["model", "repository", "check"]);
const valueSchema = z.string().refine(value => { try { validateSecretValue(value); return true; } catch { return false; } });
const createSchema = z.strictObject({ projectId: id, name: z.string().trim().min(1).max(160).refine(value => Buffer.byteLength(value) <= 160 && !/[\x00-\x1f\x7f]/.test(value)), purpose: purposeSchema, value: valueSchema });
const rotateSchema = z.strictObject({ expectedRevision: revision, value: valueSchema });
const grantSchema = z.strictObject({ reference: z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/), secretId: id, version });
const metadataColumns = 'id,tenant_id AS "tenantId",workspace_id AS "workspaceId",project_id AS "projectId",name,purpose,current_version AS "currentVersion",revision,revoked_at AS "revokedAt",created_at AS "createdAt",updated_at AS "updatedAt"';
const iso = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();
function metadata(row: QueryResultRow): HostedSecret {
  return { id: row.id, tenantId: row.tenantId, workspaceId: row.workspaceId, projectId: row.projectId, name: row.name, purpose: row.purpose,
    currentVersion: Number(row.currentVersion), revision: Number(row.revision), revokedAt: row.revokedAt ? iso(row.revokedAt) : null, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) };
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T { const parsed = schema.safeParse(value); if (!parsed.success) throw new SecretError("invalid_input"); return parsed.data; }
function safeError(cause: unknown): never {
  if (cause instanceof SecretError) throw cause;
  const code = (cause as { code?: string })?.code;
  if (code === "access_denied" || code === "42501") throw new SecretError("access_denied");
  if (code === "23505" || code === "revision_conflict") throw new SecretError("revision_conflict");
  if (code === "23503" || code === "not_found") throw new SecretError("not_found");
  if (code === "22023" || code === "23514" || code === "invalid_input") throw new SecretError("invalid_input");
  throw new SecretError("secret_unavailable");
}

/** The pool/key provider remain in the trusted service. Metadata APIs never expose resolution. */
export class PostgresSecretService implements HostedSecretService {
  constructor(private readonly pool: Pool, private readonly provider: EnvelopeKeyProvider) {
    if (!provider || typeof provider.createDataKey !== "function" || typeof provider.unwrapDataKey !== "function") throw new SecretError("secret_unavailable");
  }
  async assertServiceRole(): Promise<void> {
    try { await assertSensitiveRole(this.pool, "automatecli_secrets", ["secrets", "secret_versions", "secret_audit_events"]); } catch (cause) { return safeError(cause); }
  }
  private async transaction<T>(principal: AuthPrincipal, workspaceId: string, operation: (client: PoolClient, scope: WorkspaceScope, check: (write?: boolean) => void) => Promise<T>): Promise<T> {
    try { await this.assertServiceRole(); return await runSensitiveTransaction(this.pool, principal, workspaceId, operation); } catch (cause) { return safeError(cause); }
  }
  private async record(client: PoolClient, scope: WorkspaceScope, secretId: string, lock = false): Promise<HostedSecret> {
    const row = (await client.query(`SELECT ${metadataColumns} FROM automatecli.secrets WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3${lock ? " FOR UPDATE" : ""}`, [scope.tenantId, scope.workspaceId, secretId])).rows[0];
    if (!row) throw new SecretError("not_found"); return metadata(row);
  }
  private async storeVersion(client: PoolClient, record: HostedSecret, envelope: SecretEnvelope): Promise<void> {
    await client.query("INSERT INTO automatecli.secret_versions(tenant_id,workspace_id,project_id,secret_id,version,algorithm,key_id,wrapped_key,nonce,tag,ciphertext) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      [record.tenantId, record.workspaceId, record.projectId, record.id, record.currentVersion, envelope.algorithm, envelope.keyId, Buffer.from(envelope.wrappedKey), Buffer.from(envelope.nonce), Buffer.from(envelope.tag), Buffer.from(envelope.ciphertext)]);
  }
  private context(record: HostedSecret): SecretContext { return { tenantId: record.tenantId, workspaceId: record.workspaceId, projectId: record.projectId, secretId: record.id, version: record.currentVersion, purpose: record.purpose }; }
  private async audit(client: PoolClient, scope: WorkspaceScope, record: HostedSecret, action: string): Promise<void> {
    await client.query("INSERT INTO automatecli.secret_audit_events(tenant_id,workspace_id,id,secret_id,actor_id,action,version,revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [scope.tenantId, scope.workspaceId, randomUUID(), record.id, scope.accountId, action, record.currentVersion, record.revision]);
  }
  async list(principal: AuthPrincipal, workspaceId: string, projectValue?: string): Promise<HostedSecret[]> {
    const projectId = projectValue === undefined ? null : parse(id, projectValue);
    return this.transaction(principal, workspaceId, async (client, scope, check) => {
      check(); const rows = await client.query(`SELECT ${metadataColumns} FROM automatecli.secrets WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::uuid IS NULL OR project_id=$3) ORDER BY created_at,id LIMIT 101`, [scope.tenantId, scope.workspaceId, projectId]);
      if (rows.rows.length > 100) throw new SecretError("invalid_input"); return rows.rows.map(metadata);
    });
  }
  async get(principal: AuthPrincipal, workspaceId: string, secretValue: string): Promise<HostedSecret> {
    const secretId = parse(id, secretValue); return this.transaction(principal, workspaceId, async (client, scope, check) => { check(); return this.record(client, scope, secretId); });
  }
  async create(principal: AuthPrincipal, workspaceId: string, value: CreateSecretInput): Promise<HostedSecret> {
    const input = parse(createSchema, value);
    return this.transaction(principal, workspaceId, async (client, scope, check) => {
      check(true);
      if (!(await client.query("SELECT id FROM automatecli.projects WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3", [scope.tenantId, scope.workspaceId, input.projectId])).rowCount) throw new SecretError("not_found");
      const secretId = randomUUID();
      const context: SecretContext = { tenantId: scope.tenantId, workspaceId: scope.workspaceId, projectId: input.projectId, secretId, version: 1, purpose: input.purpose };
      const envelope = await encryptSecret(input.value, context, this.provider);
      const record = metadata((await client.query(`INSERT INTO automatecli.secrets(tenant_id,workspace_id,project_id,id,name,purpose,current_version) VALUES($1,$2,$3,$4,$5,$6,1) RETURNING ${metadataColumns}`, [scope.tenantId, scope.workspaceId, input.projectId, secretId, input.name, input.purpose])).rows[0]);
      await this.storeVersion(client, record, envelope); await this.audit(client, scope, record, "secret.created"); return record;
    });
  }
  async rotate(principal: AuthPrincipal, workspaceId: string, secretValue: string, value: RotateSecretInput): Promise<HostedSecret> {
    const secretId = parse(id, secretValue), input = parse(rotateSchema, value);
    return this.transaction(principal, workspaceId, async (client, scope, check) => {
      check(true); const current = await this.record(client, scope, secretId, true);
      if (current.revision !== input.expectedRevision) throw new SecretError("revision_conflict");
      if (current.revokedAt) throw new SecretError("secret_revoked");
      if (current.currentVersion >= Number.MAX_SAFE_INTEGER) throw new SecretError("invalid_input");
      const next = { ...current, currentVersion: current.currentVersion + 1 }, envelope = await encryptSecret(input.value, this.context(next), this.provider);
      await this.storeVersion(client, next, envelope);
      const record = metadata((await client.query(`UPDATE automatecli.secrets SET current_version=current_version+1,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3 AND revision=$4 RETURNING ${metadataColumns}`, [scope.tenantId, scope.workspaceId, secretId, current.revision])).rows[0]);
      await this.audit(client, scope, record, "secret.rotated"); return record;
    });
  }
  async revoke(principal: AuthPrincipal, workspaceId: string, secretValue: string, expectedValue: number): Promise<HostedSecret> {
    const secretId = parse(id, secretValue), expected = parse(revision, expectedValue);
    return this.transaction(principal, workspaceId, async (client, scope, check) => {
      check(true); const current = await this.record(client, scope, secretId, true);
      if (current.revision !== expected) throw new SecretError("revision_conflict");
      if (current.revokedAt) return current;
      const record = metadata((await client.query(`UPDATE automatecli.secrets SET revoked_at=clock_timestamp(),revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3 AND revision=$4 RETURNING ${metadataColumns}`, [scope.tenantId, scope.workspaceId, secretId, expected])).rows[0]);
      await this.audit(client, scope, record, "secret.revoked"); return record;
    });
  }
  boundResolver(principalValue: AuthPrincipal, workspaceValue: string, projectValue: string, purposeValue: SecretPurpose, grantsValue: readonly SecretConsumerGrant[]): SecretResolver {
    const principal = structuredClone(principalValue), workspaceId = parse(id, workspaceValue), projectId = parse(id, projectValue), purpose = parse(purposeSchema, purposeValue);
    const grants = parse(z.array(grantSchema).max(32), grantsValue);
    if (new Set(grants.map(grant => grant.reference)).size !== grants.length || new Set(grants.map(grant => grant.secretId)).size !== grants.length) throw new SecretError("invalid_input");
    return Object.freeze({ resolve: async (reference: string): Promise<string | undefined> => {
      const grant = grants.find(grant => grant.reference === reference); if (!grant) return undefined;
      return this.transaction(principal, workspaceId, async (client, scope, check) => {
        check(true);
        const row = (await client.query(`SELECT ${metadataColumns} FROM automatecli.secrets WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3 FOR SHARE`, [scope.tenantId, scope.workspaceId, grant.secretId])).rows[0];
        if (!row) throw new SecretError("not_found"); const secret = metadata(row);
        if (secret.projectId !== projectId || secret.purpose !== purpose) throw new SecretError("access_denied");
        if (secret.revokedAt || secret.currentVersion !== grant.version) throw new SecretError("secret_revoked");
        const encrypted = (await client.query("SELECT algorithm,key_id,wrapped_key,nonce,tag,ciphertext FROM automatecli.secret_versions WHERE tenant_id=$1 AND workspace_id=$2 AND secret_id=$3 AND version=$4", [scope.tenantId, scope.workspaceId, secret.id, grant.version])).rows[0];
        if (!encrypted) throw new SecretError("secret_unavailable");
        const envelope: SecretEnvelope = { algorithm: encrypted.algorithm, keyId: encrypted.key_id, wrappedKey: encrypted.wrapped_key, nonce: encrypted.nonce, tag: encrypted.tag, ciphertext: encrypted.ciphertext };
        return decryptSecret(envelope, this.context(secret), this.provider);
      });
    } });
  }
}
