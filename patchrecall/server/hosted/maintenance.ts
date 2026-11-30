import { pathToFileURL } from "node:url";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { PostgresDispatcher } from "../dispatch";
import { configureAlerts, hostedEvent, type BudgetHealth, type PublicationHealth } from "./operations";
import { alertSinkFromEnvironment } from "./alerts";
import { ArtifactRetention } from "./artifacts/retention";
import { LocalPrivateArtifactProvider } from "./artifacts/provider";
import { expireManagedBackups } from "./backup";

/** Expire abandoned leases using the established dispatcher reconciliation path. */
export async function runMaintenance(environment: NodeJS.ProcessEnv, signal: AbortSignal, once = false) {
  const connectionString = environment.HOSTED_WORKER_DATABASE_URL;
  if (!connectionString) throw new Error("A restricted worker database URL is required.");
  const seconds = Number(environment.HOSTED_SWEEP_SECONDS ?? 15);
  if (!Number.isInteger(seconds) || seconds < 2 || seconds > 300) throw new Error("Invalid maintenance interval.");
  const queueWarnSeconds = Number(environment.HOSTED_QUEUE_WARN_SECONDS ?? 60);
  if (!Number.isInteger(queueWarnSeconds) || queueWarnSeconds < 1 || queueWarnSeconds > 2_700) throw new Error("Invalid queue warning threshold.");
  const enabled = environment.HOSTED_ARTIFACT_RETENTION === "1";
  const artifactUrl = environment.HOSTED_RUNNER_ARTIFACT_DATABASE_URL;
  const artifactDirectory = environment.HOSTED_RUNNER_ARTIFACT_DIRECTORY;
  const backupDirectory = environment.HOSTED_BACKUP_RETENTION_DIRECTORY;
  if (backupDirectory !== undefined && !isAbsolute(backupDirectory)) throw Error("Backup retention needs its absolute managed backup directory.");
  if (enabled && (!artifactUrl || !artifactDirectory || !isAbsolute(artifactDirectory))) {
    throw new Error("Artifact retention needs the private artifact database role and its absolute hosted byte directory.");
  }
  const alerts = alertSinkFromEnvironment(environment, "maintenance");
  configureAlerts(alerts);
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5_000, statement_timeout: 5_000 });
  pool.on("error", () => hostedEvent("database_unavailable"));
  const artifactPool = enabled ? new Pool({ connectionString: artifactUrl, max: 2, connectionTimeoutMillis: 5_000, statement_timeout: 10_000, lock_timeout: 5_000 }) : undefined;
  artifactPool?.on("error", () => hostedEvent("database_unavailable"));
  const retention = artifactPool && artifactDirectory ? new ArtifactRetention(artifactPool, new LocalPrivateArtifactProvider(artifactDirectory)) : undefined;
  try {
    const dispatcher = new PostgresDispatcher(pool);
    await dispatcher.assertWorkerRole();
    let queueDelayed = false;
    let previousBudgetRisk = "";
    let previousPublicationRisk = "";
    while (!signal.aborted) {
      try {
        const count = await dispatcher.sweepExpired();
        if (count > 0) hostedEvent("jobs_need_attention", { count });
      } catch (error) {
        if (once) throw error;
        hostedEvent("maintenance_failure");
      }
      if (retention && !signal.aborted) {
        try {
          const { expired, failed } = await retention.sweep(signal);
          if (expired) hostedEvent("artifacts_expired", { count: expired });
          if (failed) {
            if (once) throw Error("One or more hosted artifacts remain pending expiration.");
            hostedEvent("artifact_retention_failure", { count: failed });
          }
        } catch (error) {
          if (once) throw error;
          hostedEvent("artifact_retention_failure");
        }
      }
      if (backupDirectory && !signal.aborted) {
        try {
          const { expired, failed } = await expireManagedBackups(backupDirectory, Date.now(), signal);
          if (expired) hostedEvent("backups_expired", { count: expired });
          if (failed) {
            if (once) throw Error("One or more hosted backups remain pending expiration.");
            hostedEvent("backup_failure", { count: failed });
          }
        } catch (error) {
          if (once) throw error;
          hostedEvent("backup_failure");
        }
      }
      if (!signal.aborted) {
        try {
          const { rows: [queue] } = await pool.query<{ queued: number; oldestQueuedMs: number; reconciliationRequired: number }>(`
            SELECT count(*) FILTER (WHERE queue_status='queued')::int AS queued,
              greatest(0, floor(extract(epoch FROM statement_timestamp() -
                min(updated_at) FILTER (WHERE queue_status='queued')) * 1000))::double precision AS "oldestQueuedMs",
              count(*) FILTER (WHERE queue_status='reconciliation_required')::int AS "reconciliationRequired"
            FROM automatecli.jobs WHERE queue_status IN ('queued','reconciliation_required')
          `);
          hostedEvent("queue_health", queue);
          const overdue = queue.queued > 0 && queue.oldestQueuedMs >= queueWarnSeconds * 1_000;
          if (overdue && !queueDelayed) hostedEvent("queue_delay", { count: queue.queued, durationMs: queue.oldestQueuedMs });
          queueDelayed = overdue;
        } catch (error) {
          hostedEvent("queue_monitor_failure");
          if (once) throw error;
        }
      }
      if (!signal.aborted) {
        try {
          const { rows: [budget] } = await pool.query<BudgetHealth>("SELECT * FROM automatecli.budget_health()");
          if (!budget) throw new Error("Budget settings are missing.");
          hostedEvent("budget_health", budget);
          const { globalOverCap, tenantsOverCap, unresolvedNeedsReconciliation, operationOverruns } = budget;
          const risk = [globalOverCap, tenantsOverCap, unresolvedNeedsReconciliation, operationOverruns].join(":");
          if (risk !== previousBudgetRisk && (globalOverCap || [tenantsOverCap, unresolvedNeedsReconciliation, operationOverruns].some(count => count !== "0"))) {
            hostedEvent("budget_attention", { globalOverCap, tenantsOverCap, unresolvedNeedsReconciliation, operationOverruns });
          }
          previousBudgetRisk = risk;
        } catch (error) {
          hostedEvent("budget_monitor_failure");
          if (once) throw error;
        }
      }
      if (!signal.aborted) {
        try {
          const { rows: [publication] } = await pool.query<PublicationHealth>("SELECT * FROM automatecli.publication_health()");
          if (!publication) throw new Error("Publication health is unavailable.");
          hostedEvent("publication_health", publication);
          const { stalled, reconciliationRequired, oldestUnresolvedMs } = publication;
          const risk = `${stalled}:${reconciliationRequired}`;
          if (risk !== previousPublicationRisk && (stalled > 0 || reconciliationRequired > 0)) {
            hostedEvent("publication_attention", { stalled, reconciliationRequired, durationMs: oldestUnresolvedMs });
          }
          previousPublicationRisk = risk;
        } catch (error) {
          hostedEvent("publication_monitor_failure");
          if (once) throw error;
        }
      }
      if (once) return;
      try { await delay(seconds * 1_000, undefined, { signal }); }
      catch (error) { if (!signal.aborted) throw error; }
    }
  } finally { await Promise.all([pool.end(), artifactPool?.end()]); await alerts?.flush(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const shutdown = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => shutdown.abort());
  try { await runMaintenance(process.env, shutdown.signal, process.argv.includes("--once")); }
  catch { hostedEvent("maintenance_failure"); process.exitCode = 1; }
}
