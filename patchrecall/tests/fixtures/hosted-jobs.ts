import { randomUUID } from "node:crypto";
import { protocolDigest, type JobAuthority, type JobEnvelope, type ProtocolScope } from "../../server/protocol";
import type { AuthPrincipal } from "../../server/hosted/auth/types";
import type { TestPostgres } from "../helpers/postgres";
type ProjectBinding = Pick<ProtocolScope, "tenantId" | "workspaceId" | "projectId">;

/** A structurally complete protocol fixture. It supplies no actual repository,
 * source bytes, secret, model process or engine execution. */
export function buildJobTemplate(binding: ProjectBinding, runnerId = "test-runner"): { job: JobEnvelope; authority: JobAuthority } {
  const scope = { ...binding, runId: randomUUID(), attemptId: randomUUID() };
  const settings: JobEnvelope["settings"] = {
    version: 1, maxAttempts: 2,
    modelRoute: { id: "fixture-local-model", provider: "ollama", model: "fixture-local-model", modelVersion: "fixture-1" },
    reviewer: { id: "fixture-local-reviewer", engine: "selected-model", model: "fixture-local-model", modelVersion: "fixture-1" },
    setupPlan: [], checkPlan: { version: 1, commands: [{ id: "fixture-check", toolRef: "fixture-tool", args: ["test"], cwd: ".", timeoutSeconds: 60, secretRefs: [] }] },
    limits: { inputBytes: 12_000, outputBytes: 262_144, maxArtifactBytes: 65_536, maxArtifacts: 8, maxEvents: 100, maxModelInputTokens: 1_000, maxModelOutputTokens: 256, maxRuntimeSeconds: 3_600 },
  };
  const policy: JobEnvelope["policy"] = { version: 1, digest: protocolDigest({ version: 1, review: "required", sourceSharing: "metadata-only", integrity: "required" }), review: "required", sourceSharing: "metadata-only", integrity: "required" };
  const createdAt = new Date().toISOString(), reservationId = randomUUID();
  const job: JobEnvelope = { protocolVersion: 1, scope, assignment: { mode: "local", runnerId, runnerVersion: "1.0.0" },
    snapshot: { id: randomUUID(), baseSha: "a".repeat(40), treeHash: "b".repeat(40), source: { kind: "local", alias: "fixture-repository" } },
    task: { kind: "change", text: "Synthetic template task." }, permittedPaths: ["src/index.ts"], settings, settingsDigest: protocolDigest(settings), policy,
    verificationVersion: 1, checkPlanDigest: protocolDigest(settings.checkPlan), secretReferences: [], inputArtifacts: [],
    budget: { reservationId, currency: "USD", maxCostMicrounits: 0, maxModelTokens: 1_256 }, createdAt, deadlineAt: new Date(Date.parse(createdAt) + 3_600_000).toISOString(),
  };
  const authority: JobAuthority = { scope, jobDigest: protocolDigest(job), reservationId, secretReferences: [], repositoryGrants: [], artifacts: [],
    toolGrants: [{ id: "fixture-tool", runnerId, binding }], localAliases: [{ alias: "fixture-repository", runnerId, binding }] };
  return { job, authority };
}

export async function seedHostedJobs(database: Pick<TestPostgres, "adminPool">, options: { workerId?: string } = {}) {
  const workerId = options.workerId ?? "test-runner";
  const ids = { alice: randomUUID(), bob: randomUUID(), viewer: randomUUID(), tenantA: randomUUID(), tenantB: randomUUID(), workspaceA: randomUUID(), workspaceB: randomUUID(), projectA: randomUUID(), projectB: randomUUID(), runA: randomUUID(), runB: randomUUID() };
  const issuer = "https://jobs.example.test", expiry = new Date(Date.now() + 3_600_000).toISOString();
  const principals: { alice: AuthPrincipal; bob: AuthPrincipal; viewer: AuthPrincipal } = {
    alice: { issuer, subject: "alice", sessionId: "jobs-alice", expiresAt: expiry },
    bob: { issuer, subject: "bob", sessionId: "jobs-bob", expiresAt: expiry },
    viewer: { issuer, subject: "viewer", sessionId: "jobs-viewer", expiresAt: expiry },
  };
  for (const account of ["alice", "bob", "viewer"] as const) {
    await database.adminPool.query("INSERT INTO automatecli.accounts(id,issuer,subject) VALUES($1,$2,$3)", [ids[account], issuer, account]);
    await database.adminPool.query("INSERT INTO automatecli.sessions(account_id,provider_session_id,expires_at) VALUES($1,$2,$3)", [ids[account], principals[account].sessionId, expiry]);
  }
  for (const suffix of ["A", "B"] as const) {
    const tenant = ids[`tenant${suffix}`], workspace = ids[`workspace${suffix}`], project = ids[`project${suffix}`], run = ids[`run${suffix}`];
    await database.adminPool.query("INSERT INTO automatecli.tenants(id,name) VALUES($1,$2)", [tenant, `Tenant ${suffix}`]);
    await database.adminPool.query("INSERT INTO automatecli.workspaces(tenant_id,id,name) VALUES($1,$2,$3)", [tenant, workspace, `Workspace ${suffix}`]);
    await database.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'owner')", [tenant, workspace, suffix === "A" ? ids.alice : ids.bob]);
    await database.adminPool.query("INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name) VALUES($1,$2,$3,$4)", [tenant, workspace, project, `Project ${suffix}`]);
    await database.adminPool.query("INSERT INTO automatecli.runs(tenant_id,workspace_id,project_id,id,task) VALUES($1,$2,$3,$4,$5)", [tenant, workspace, project, run, `Synthetic tenant ${suffix} repair request.`]);
  }
  await database.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$2,$3,'viewer')", [ids.tenantA, ids.workspaceA, ids.viewer]);
  await database.adminPool.query("INSERT INTO automatecli.dispatcher_workers(id,version,protocol_version) VALUES($1,'1.0.0',1)", [workerId]);
  const templates = { a: buildJobTemplate({ tenantId: ids.tenantA, workspaceId: ids.workspaceA, projectId: ids.projectA }, workerId), b: buildJobTemplate({ tenantId: ids.tenantB, workspaceId: ids.workspaceB, projectId: ids.projectB }, workerId) };
  for (const template of Object.values(templates)) await database.adminPool.query("INSERT INTO automatecli.project_execution_templates(tenant_id,workspace_id,project_id,job_json,authority_json) VALUES($1,$2,$3,$4::jsonb,$5::jsonb)", [template.job.scope.tenantId, template.job.scope.workspaceId, template.job.scope.projectId, JSON.stringify(template.job), JSON.stringify(template.authority)]);
  return { ...ids, workerId, principals, templates };
}
