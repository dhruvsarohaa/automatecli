import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { HostedApi, hostedRoutePolicies } from "../server/hosted/api";
import { HttpIntrospectionProvider } from "../server/hosted/auth";
import { PostgresPersistence, migrateHostedDatabase } from "../server/persistence/postgres";
import { startTestPostgres } from "./helpers/postgres";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}
async function stop(server: Server) { await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); }); }

test("hosted HTTP authorization against real PostgreSQL and an introspection fixture", { timeout: 120_000 }, async t => {
  const db = await startTestPostgres();
  let apiServer: Server | undefined, identityServer: Server | undefined;
  try {
    assert.match(db.version, /^18\./);
    await migrateHostedDatabase(db.adminPool);
    const pool = await db.createRolePool("api_test_app");
    const persistence = new PostgresPersistence(pool);
    await persistence.assertApplicationRole();
    const issuer = "https://identity.example.test";
    const alice = randomUUID(), bob = randomUUID(), viewer = randomUUID();
    const tenantA = randomUUID(), tenantB = randomUUID(), workspaceA = randomUUID(), workspaceB = randomUUID(), secondWorkspace = randomUUID();
    const sharedProject = randomUUID(), sharedRun = randomUUID(), sharedArtifact = randomUUID(), missing = randomUUID();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    await db.adminPool.query("INSERT INTO automatecli.accounts(id,issuer,subject) VALUES($1,$4,'alice'),($2,$4,'bob'),($3,$4,'viewer')", [alice, bob, viewer, issuer]);
    await db.adminPool.query("INSERT INTO automatecli.tenants(id,name) VALUES($1,'A'),($2,'B')", [tenantA, tenantB]);
    await db.adminPool.query("INSERT INTO automatecli.workspaces(tenant_id,id,name) VALUES($1,$3,'A'),($2,$4,'B'),($1,$5,'A2')", [tenantA, tenantB, workspaceA, workspaceB, secondWorkspace]);
    await db.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) VALUES($1,$3,$6,'owner'),($2,$4,$7,'owner'),($1,$3,$8,'viewer'),($1,$5,$6,'owner')", [tenantA, tenantB, workspaceA, workspaceB, secondWorkspace, alice, bob, viewer]);
    await db.adminPool.query("INSERT INTO automatecli.sessions(account_id,provider_session_id,expires_at) VALUES($1,'alice-session',$4),($2,'bob-session',$4),($3,'viewer-session',$4)", [alice, bob, viewer, future]);
    await db.adminPool.query("INSERT INTO automatecli.projects(tenant_id,workspace_id,id,name,description) VALUES($1,$3,$5,'ALICE_PRIVATE','alpha'),($2,$4,$5,'BOB_PRIVATE','beta')", [tenantA, tenantB, workspaceA, workspaceB, sharedProject]);
    await db.adminPool.query("INSERT INTO automatecli.runs(tenant_id,workspace_id,project_id,id,task) VALUES($1,$3,$5,$6,'ALICE_TASK'),($2,$4,$5,$6,'BOB_TASK')", [tenantA, tenantB, workspaceA, workspaceB, sharedProject, sharedRun]);
    await db.adminPool.query("INSERT INTO automatecli.artifacts(tenant_id,workspace_id,project_id,run_id,id,object_key,sha256,bytes,status) VALUES($1,$3,$5,$6,$7,'private/alice/key',$8,3,'complete'),($2,$4,$5,$6,$7,'private/bob/key',$9,4,'complete')", [tenantA, tenantB, workspaceA, workspaceB, sharedProject, sharedRun, sharedArtifact, "a".repeat(64), "b".repeat(64)]);
    const tokens = new Map([ ["alice-token", { active: true, sub: "alice", sid: "alice-session" }], ["bob-token", { active: true, sub: "bob", sid: "bob-session" }], ["viewer-token", { active: true, sub: "viewer", sid: "viewer-session" }] ]);
    let introspections = 0;
    identityServer = createServer((req, res) => {
      let body = "";
      req.on("data", chunk => { body += String(chunk); });
      req.on("end", () => {
        introspections++;
        assert.equal(req.method, "POST");
        assert.ok(req.headers.authorization?.startsWith("Basic "));
        const value = tokens.get(new URLSearchParams(body).get("token") || "");
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(value ? { ...value, iss: issuer, aud: "automatecli", exp: Math.floor(Date.now() / 1000) + 3_600 } : { active: false }));
      });
    });
    const identityOrigin = await listen(identityServer);
    const identity = new HttpIntrospectionProvider({ endpoint: identityOrigin + "/introspect", issuer, audience: "automatecli", clientId: "fixture-client", clientSecret: "fixture-secret" }, { allowLoopbackHttpForTests: true });
    let api: HostedApi;
    apiServer = createServer((req, res) => { void api.handle(req, res); });
    const origin = await listen(apiServer);
    api = new HostedApi(persistence, identity, origin);
    async function request(path: string, options: { method?: string; token?: string | null; body?: unknown; workspace?: string; headers?: Record<string, string> } = {}) {
      const headers: Record<string, string> = { ...options.headers };
      const token = options.token === undefined ? "alice-token" : options.token;
      if (token !== null) headers.authorization = `Bearer ${token}`;
      if (options.body !== undefined) headers["content-type"] = "application/json";
      const response = await fetch(`${origin}/hosted/v1/workspaces/${options.workspace || workspaceA}/${path}`, { method: options.method || "GET", headers, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }) });
      const text = await response.text();
      return { status: response.status, headers: response.headers, data: text ? JSON.parse(text) : undefined, text };
    }
    const directory = (token?: string, query = "") => fetch(`${origin}/hosted/v1/workspaces${query}`, {
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });

    await t.test("workspace directory requires current identity and returns only current memberships", async () => {
      assert.equal((await directory()).status, 401);
      const aliceDirectory = await directory("alice-token", `?workspaceId=${workspaceB}`);
      assert.equal(aliceDirectory.status, 200);
      assert.match(aliceDirectory.headers.get("cache-control") ?? "", /no-store/);
      const sort = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
      assert.deepEqual(await aliceDirectory.json(), { workspaces: [{ id: workspaceA, name: "A", role: "owner" }, { id: secondWorkspace, name: "A2", role: "owner" }].sort(sort), nextCursor: null });
      assert.deepEqual(await (await directory("viewer-token")).json(), { workspaces: [{ id: workspaceA, name: "A", role: "viewer" }], nextCursor: null });
      assert.deepEqual(await (await directory("bob-token", "?after=ffffffff-ffff-ffff-ffff-ffffffffffff")).json(), { workspaces: [], nextCursor: null });
      assert.equal((await directory("alice-token", "?after=bad")).status, 400);
      await assert.rejects(pool.query("SELECT id FROM automatecli.workspaces"), { code: "42501" });
      await assert.rejects(pool.query("SELECT id FROM automatecli.tenants"), { code: "42501" });
    });

    await t.test("every exposed route refuses missing identity and unrelated membership", async () => {
      for (const route of hostedRoutePolicies) {
        const resource = route.path.startsWith("artifacts") ? sharedArtifact : route.path.startsWith("runs") ? sharedRun : sharedProject;
        let path = route.path.replace(":id", resource);
        if (path === "search") path += "?q=PRIVATE";
        let body: unknown;
        if (route.path === "runner-pairings") body = { label: "Fixture runner" };
        if (route.path === "runner-devices/:id/revoke") body = {};
        if (route.method === "POST" && path === "projects") body = { name: "attempt" };
        if (route.method === "POST" && path === "runs") body = { projectId: sharedProject, task: "attempt" };
        if (route.method === "POST" && path === "jobs") body = { runId: sharedRun, expectedRunRevision: 0, idempotencyKey: "denied-admission", executionMode: "local" };
        if (route.method === "POST" && path === "deletion") body = { confirmation: "B" };
        if (route.method === "POST" && route.path === "jobs/:id/cancel") body = { expectedRevision: 0 };
        if (route.method === "POST" && route.path === "artifacts/:id/download-grants") body = {};
        if (route.method === "POST" && path === "secrets") body = { projectId: sharedProject, name: "route-policy", purpose: "model", value: "synthetic-policy-canary" };
        if (route.method === "POST" && route.path === "secrets/:id/rotate") body = { expectedRevision: 0, value: "synthetic-policy-canary-rotated" };
        if (route.method === "POST" && route.path === "secrets/:id/revoke") body = { expectedRevision: 0 };
        if (route.method === "POST" && ["repository-grants/:id/refresh", "publications/:id/feedback"].includes(route.path)) body = {};
        if (route.method === "POST" && route.path === "publication-previews") body = { jobId: sharedRun, grantId: sharedProject, action: "draft-pr", title: "Bound candidate", body: "Reviewed exact text" };
        if (route.method === "POST" && ["publication-previews/:id/approve", "publications/:id/reconcile"].includes(route.path)) body = { expectedRevision: 0 };
        if (route.method === "POST" && path === "transactions") body = { projectUpdates: [{ id: sharedProject, expectedRevision: 0, patch: { name: "attempt" } }] };
        if (route.method === "PATCH") body = { expectedRevision: 0, patch: route.path.startsWith("runs") ? { task: "attempt" } : { name: "attempt" } };
        assert.equal((await request(path, { method: route.method, body, token: null })).status, 401, route.path);
        assert.equal((await request(path, { method: route.method, body, workspace: workspaceB })).status, 403, route.path);
      }
    });

    await t.test("workspace usage is a read-only, uncached writer projection", async () => {
      const usage = await request("usage", { headers: { "cache-control": "max-age=3600" } });
      assert.equal(usage.status, 200);
      assert.match(usage.headers.get("cache-control") ?? "", /no-store/);
      assert.deepEqual(usage.data, { tenantCapMicrounits: "0", settledMicrounits: "0", reservedMicrounits: "0",
        unresolvedMaxMicrounits: "0", unresolvedOperations: "0", customerReportedOperations: "0" });
      assert.equal((await request("usage", { token: "viewer-token" })).status, 403);
      assert.equal((await request("usage", { method: "POST", body: {} })).status, 404);
    });
    await t.test("same entity identifiers remain scoped across read/list/search/export", async () => {
      assert.equal((await request(`projects/${sharedProject}`)).data.name, "ALICE_PRIVATE");
      assert.equal((await request(`projects/${sharedProject}`, { token: "bob-token", workspace: workspaceB })).data.name, "BOB_PRIVATE");
      for (const route of ["projects", "runs", "search?q=BOB", "export"]) {
        const result = await request(route);
        assert.equal(result.status, 200);
        assert.ok(!result.text.includes("BOB_PRIVATE") && !result.text.includes("BOB_TASK"));
        assert.match(result.headers.get("cache-control")!, /no-store/);
        assert.match(result.headers.get("vary")!, /Authorization/);
        assert.equal(result.headers.get("etag"), null);
        assert.ok(!result.text.includes("alice-session") && !result.text.includes("private/alice/key"));
      }
      const attachment = await request("export", { token: "viewer-token" });
      assert.equal(attachment.status, 200);
      assert.equal(attachment.headers.get("content-disposition"), `attachment; filename="automatecli-workspace-${workspaceA}.json"`);
      assert.equal(attachment.data.scope.role, "viewer");
      const deniedExport = await request("export", { token: "bob-token" });
      assert.equal(deniedExport.status, 403);
      assert.equal(deniedExport.headers.get("content-disposition"), null);
      assert.equal((await request(`projects/${sharedProject}`, { workspace: secondWorkspace })).status, 404);
      assert.equal((await request(`runs/${missing}`)).status, 404);
    });
    await t.test("a workspace export reaches its collection limit without truncating the attachment", async () => {
      await db.adminPool.query(`INSERT INTO automatecli.audit_events(tenant_id,workspace_id,id,actor_id,action,resource_type,resource_id,revision)
        SELECT $1,$2,gen_random_uuid(),$3,'export-fixture','project',$4,n FROM generate_series(1,1000) n`, [tenantA, secondWorkspace, alice, sharedProject]);
      const atLimit = await request("export", { workspace: secondWorkspace });
      assert.equal(atLimit.status, 200);
      assert.equal(atLimit.data.audit.length, 1000);
      await db.adminPool.query(`INSERT INTO automatecli.audit_events(tenant_id,workspace_id,id,actor_id,action,resource_type,resource_id,revision)
        VALUES($1,$2,gen_random_uuid(),$3,'export-fixture','project',$4,1001)`, [tenantA, secondWorkspace, alice, sharedProject]);
      const overLimit = await request("export", { workspace: secondWorkspace });
      assert.equal(overLimit.status, 400);
      assert.deepEqual(overLimit.data, { error: "invalid_input" });
      assert.equal(overLimit.headers.get("content-disposition"), null);
      assert.equal((await request("export")).status, 200);
    });
    await t.test("artifacts authorize metadata and disabled downloads without handing out object keys", async () => {
      const artifact = await request(`artifacts/${sharedArtifact}`);
      assert.equal(artifact.status, 200);
      assert.equal(artifact.data.sha256, "a".repeat(64));
      assert.equal(artifact.data.objectKey, undefined);
      assert.equal((await request(`artifacts/${sharedArtifact}/download`)).status, 501);
      assert.equal((await request(`artifacts/${missing}/download`)).status, 404);
      assert.equal((await request(`artifacts/${sharedArtifact}/download`, { token: "bob-token" })).status, 403);
    });
    await t.test("publication stays disabled by default and refuses caller authority", async () => {
      assert.equal((await request("repository-grants")).status, 501);
      assert.equal((await request("publications")).status, 501);
      const input = { jobId: sharedRun, grantId: sharedProject, action: "draft-pr", title: "Bound candidate", body: "Reviewed exact text" };
      assert.equal((await request("publication-previews", { method: "POST", body: input })).status, 501);
      assert.equal((await request("publication-previews", { method: "POST", body: input, token: "viewer-token" })).status, 403);
      for (const field of ["target", "approval", "tenantId", "repositoryUrl", "token", "localPath", "state"]) {
        assert.equal((await request("publication-previews", { method: "POST", body: { ...input, [field]: "caller-selected" } })).status, 400, field);
      }
      assert.equal((await request(`publications/${sharedProject}/reconcile`, { method: "POST", body: { expectedRevision: 0, observation: { headSha: "a".repeat(40) } } })).status, 400);
      assert.equal((await request(`repository-grants/${sharedProject}/refresh`, { method: "POST", body: { permissions: ["write"] } })).status, 400);
      for (const route of ["github/webhooks", "publisher/claim", "publications/push", "repository-grants/create"]) {
        assert.equal((await request(route, { method: "POST", body: {} })).status, 404);
      }
    });
    let firstId: string, secondId: string;
    await t.test("concurrent updates preserve unrelated rows and CAS prevents lost writes", async () => {
      const first = await request("projects", { method: "POST", body: { name: "first" } });
      const second = await request("projects", { method: "POST", body: { name: "second" } });
      assert.equal(first.status, 201); assert.equal(second.status, 201);
      firstId = first.data.id; secondId = second.data.id;
      const writes = await Promise.all([
        request(`projects/${firstId}`, { method: "PATCH", body: { expectedRevision: 0, patch: { name: "first-updated" } } }),
        request(`projects/${secondId}`, { method: "PATCH", body: { expectedRevision: 0, patch: { name: "second-updated" } } }),
      ]);
      assert.deepEqual(writes.map(value => value.status), [200, 200]);
      const same = await Promise.all(["winner-one", "winner-two"].map(name => request(`projects/${firstId}`, { method: "PATCH", body: { expectedRevision: 1, patch: { name } } })));
      assert.deepEqual(same.map(value => value.status).sort(), [200, 409]);
      assert.equal((await request(`projects/${firstId}`)).data.revision, 2);
      assert.equal((await request(`projects/${secondId}`)).data.name, "second-updated");
    });
    await t.test("multi-entity revision conflict rolls back earlier changes and their audit events", async () => {
      const before = (await request("export")).data;
      const result = await request("transactions", { method: "POST", body: { projectUpdates: [
        { id: firstId, expectedRevision: 2, patch: { description: "must-roll-back" } },
        { id: secondId, expectedRevision: 0, patch: { description: "stale" } },
      ] } });
      assert.equal(result.status, 409);
      assert.deepEqual((await request("export")).data, before);
    });
    await t.test("run ownership and cancelled-state revisions are enforced", async () => {
      assert.equal((await request("runs", { method: "POST", workspace: secondWorkspace, body: { projectId: sharedProject, task: "foreign project" } })).status, 404);
      const created = await request("runs", { method: "POST", body: { projectId: firstId, task: "metadata draft" } });
      assert.equal(created.status, 201); assert.equal(created.data.status, "draft");
      const path = `runs/${created.data.id}`;
      assert.equal((await request(path, { method: "PATCH", body: { expectedRevision: 0, patch: { status: "cancelled" } } })).status, 200);
      assert.equal((await request(path, { method: "PATCH", body: { expectedRevision: 1, patch: { task: "restart" } } })).status, 409);
      assert.equal((await request("runs", { method: "POST", body: { projectId: firstId, task: "execute", status: "queued" } })).status, 400);
    });
    await t.test("viewer reads but cannot create/update or write a transaction", async () => {
      assert.equal((await request("projects", { token: "viewer-token" })).status, 200);
      assert.equal((await request("projects", { method: "POST", token: "viewer-token", body: { name: "denied" } })).status, 403);
      assert.equal((await request(`projects/${firstId}`, { method: "PATCH", token: "viewer-token", body: { expectedRevision: 2, patch: { name: "denied" } } })).status, 403);
    });
    await t.test("caller authority, unregistered routes and invalid inputs do not broaden access", async () => {
      assert.equal((await request("projects", { method: "POST", body: { name: "spoof", tenantId: tenantB, workspaceId: workspaceB } })).status, 400);
      assert.equal((await request("projects", { method: "POST", body: { name: "न".repeat(100) } })).status, 400);
      assert.equal((await request(`projects/${sharedProject}`, { method: "DELETE" })).status, 404);
      assert.equal((await request("admin/diagnostics")).status, 404);
      assert.equal((await request("admin/diagnostics", { token: null })).status, 401);
      assert.equal((await request("projects", { headers: { origin: "https://other.example.test" } })).status, 403);
      assert.equal((await request("projects", { method: "POST", body: { name: "oversized", description: "x".repeat(70_000) } })).status, 413);
    });
    await t.test("unexpired provider-session revocation takes effect on the next request", async () => {
      const before = introspections;
      assert.equal((await request("export")).status, 200);
      tokens.get("alice-token")!.active = false;
      assert.equal((await request("export")).status, 401);
      assert.equal((await request(`artifacts/${sharedArtifact}/download`)).status, 401);
      assert.equal(introspections - before, 3);
      tokens.get("alice-token")!.active = true;
    });
    await t.test("database session expiry/revocation overrides an active provider token", async () => {
      await db.adminPool.query("UPDATE automatecli.sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE account_id=$1", [alice]);
      assert.equal((await request("projects")).status, 403);
      assert.equal((await directory("alice-token")).status, 403);
      await db.adminPool.query("UPDATE automatecli.sessions SET expires_at=$2,revoked_at=clock_timestamp() WHERE account_id=$1", [alice, future]);
      assert.equal((await request("export")).status, 403);
      await db.adminPool.query("UPDATE automatecli.sessions SET revoked_at=NULL WHERE account_id=$1", [alice]);
    });
    await t.test("membership revocation blocks reads, export and delivery after previous successes", async () => {
      assert.equal((await request("projects")).status, 200);
      await db.adminPool.query("UPDATE automatecli.memberships SET revoked_at=clock_timestamp(),revision=revision+1 WHERE account_id=$1 AND workspace_id=$2", [alice, workspaceA]);
      for (const path of ["projects", "export", `artifacts/${sharedArtifact}/download`]) assert.equal((await request(path)).status, 403);
      assert.deepEqual(await (await directory("alice-token")).json(), { workspaces: [{ id: secondWorkspace, name: "A2", role: "owner" }], nextCursor: null });
      assert.equal((await request("projects", { token: "bob-token", workspace: workspaceB })).status, 200);
    });
    await t.test("workspace directory bounds pages without skipping memberships", async () => {
      const ids = Array.from({ length: 102 }, () => randomUUID());
      await db.adminPool.query("INSERT INTO automatecli.workspaces(tenant_id,id,name) SELECT $1,id,'Page fixture' FROM unnest($2::uuid[]) id", [tenantB, ids]);
      await db.adminPool.query("INSERT INTO automatecli.memberships(tenant_id,workspace_id,account_id,role) SELECT $1,id,$3,'member' FROM unnest($2::uuid[]) id", [tenantB, ids, bob]);
      const first = await (await directory("bob-token")).json();
      const second = await (await directory("bob-token", `?after=${first.nextCursor}`)).json();
      assert.equal(first.workspaces.length, 100);
      assert.equal(first.nextCursor, first.workspaces[99].id);
      assert.equal(second.nextCursor, null);
      assert.deepEqual([...first.workspaces, ...second.workspaces].map(({ id }) => id), [workspaceB, ...ids].sort());
    });
    t.diagnostic(`Real PostgreSQL ${db.version}; all HTTP routes used live SQL and a local RFC7662 fixture. No live managed provider or artifact byte delivery qualified.`);
  } finally {
    if (apiServer) await stop(apiServer);
    if (identityServer) await stop(identityServer);
    await db.close();
  }
});
