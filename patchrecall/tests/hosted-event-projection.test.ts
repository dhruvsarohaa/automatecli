import test from "node:test";
import assert from "node:assert/strict";
import { projectAcceptedJobEvent } from "../server/persistence/postgres/scheduling-admission";

test("customer event history omits nested private artifact keys while preserving and detaching evidence metadata", () => {
  const scope = { tenantId: "tenant", workspaceId: "workspace", projectId: "project", runId: "run", attemptId: "attempt" };
  const wire = { protocolVersion: 1, scope, runnerId: "runner", leaseId: "lease", fencingToken: 1, sequence: 2, dedupId: "receipt", occurredAt: "2026-11-17T00:00:00.000Z", type: "artifacts-committed",
    manifest: { protocolVersion: 1, scope, artifacts: [{ id: "diff", objectKey: "private/customer/source.patch", sha256: "a".repeat(64), bytes: 4, role: "diff", mediaType: "text/plain" }] },
  };
  const before = structuredClone(wire);
  const result = projectAcceptedJobEvent({ jobId: "job", cursor: "2", attemptId: "attempt", sequence: 2, payload: wire, acceptedAt: new Date("2026-11-17T00:00:01.000Z") });
  assert.equal(result.cursor, 2);
  assert.equal(result.type, "artifacts-committed");
  assert.ok(!JSON.stringify(result).includes("objectKey") && !JSON.stringify(result).includes("private/customer"));
  assert.deepEqual(result.payload.manifest, { protocolVersion: 1, scope, artifacts: [{ id: "diff", sha256: "a".repeat(64), bytes: 4, role: "diff", mediaType: "text/plain" }] });
  const publicScope = result.payload.scope as Record<string, unknown>;
  publicScope.projectId = "changed-public-copy";
  assert.deepEqual(wire, before);
});
