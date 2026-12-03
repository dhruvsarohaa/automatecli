import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { LivePublisher, type LivePublication } from "../server/hosted/publication/live";
import { PublicationError, type PublicationClaim } from "../server/hosted/publication/types";
import { startTestPostgres } from "./helpers/postgres";

// Starts a real PostgreSQL server, so it runs with the other integration suites (npm run test:hosted), not in npm test:
// PostgreSQL refuses to start under an administrator account such as the Windows CI runner.
test("a sweep resumes reconciled operations, hands expired leases to the claim and survives one failing claim", async t => {
  const db = await startTestPostgres(); t.after(() => db.close());
  await db.adminPool.query("CREATE SCHEMA automatecli; CREATE TABLE automatecli.publication_operations(id uuid PRIMARY KEY, stage text NOT NULL, lease_id uuid, lease_expires_at timestamptz, created_at timestamptz NOT NULL)");
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const rows: [number, string, "none" | "live" | "expired"][] = [
    [1, "prepared", "none"],            // its claim fails; the rest of the sweep still runs
    [2, "prepared", "none"],            // newly approved
    [3, "branch-confirmed", "none"],    // reconciliation confirmed the push; the pull request is still to be created
    [4, "push-intent", "expired"],      // a worker stopped mid-publication; the claim moves it to reconciliation
    [5, "prepared", "expired"],         // failed before publication started
    [6, "prepared", "live"],            // another worker holds it
    [7, "complete", "none"], [8, "reconciliation-required", "expired"], [9, "aborted", "none"],
  ];
  for (const [n, stage, lease] of rows) {
    await db.adminPool.query(`INSERT INTO automatecli.publication_operations VALUES($1,$2,$3,${lease === "live" ? "clock_timestamp()+interval '30 seconds'" : lease === "expired" ? "clock_timestamp()-interval '1 second'" : "NULL"},timestamptz '2026-11-30T00:00:00Z'+make_interval(secs=>$4))`,
      [id(n), stage, lease === "none" ? null : id(100 + n), n]);
  }
  const claimed: string[] = [], published: string[] = [];
  const publication = { async claim(operationId: string) {
    claimed.push(operationId);
    if (operationId === id(1)) throw new PublicationError("approval_invalid");
    return [id(4), id(5)].includes(operationId) ? null : { operationId } as unknown as PublicationClaim;
  } };
  class Probe extends LivePublisher { override async publish(claim: PublicationClaim) { published.push(claim.operationId); return { baseSha: "a".repeat(40), headSha: null }; } }
  const worker = new Probe({ connection: {}, publication } as unknown as LivePublication, db.adminPool, {} as never, {} as never, path.resolve("/srv/store"), "sweep-test");
  assert.deepEqual(await worker.sweep(), { completed: 2, failed: 1 });
  assert.deepEqual(claimed, [1, 2, 3, 4, 5].map(id));
  assert.deepEqual(published, [id(2), id(3)]);
});
