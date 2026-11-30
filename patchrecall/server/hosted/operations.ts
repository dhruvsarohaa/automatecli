type HostedEvent = "api_response" | "identity_verification" | "database_unavailable" | "maintenance_failure" | "jobs_need_attention" |
  "queue_health" | "queue_delay" | "queue_monitor_failure" | "artifacts_expired" | "artifact_retention_failure" | "backup_failure" | "backups_expired" |
  "budget_health" | "budget_attention" | "budget_monitor_failure" | "publication_health" | "publication_attention" | "publication_monitor_failure" | "model_request" | "publications_completed" | "publication_failure";
export type BudgetHealth = {
  paidEnabled: boolean; capMicrounits: string; exposureMicrounits: string; settledMicrounits: string;
  pendingMicrounits: string; globalOverCap: boolean; tenantsOverCap: string;
  unresolvedPlatformOperations: string; unresolvedNeedsReconciliation: string; operationOverruns: string;
};
export type PublicationHealth = {
  publishing: number; waiting: number; stalled: number; reconciliationRequired: number;
  oldestWaitingMs: number; oldestUnresolvedMs: number;
};
type Measurement = Partial<BudgetHealth> & Partial<PublicationHealth> & { routeId?: string; outcome?: string; providerMs?: number; status?: number; durationMs?: number; count?: number; queued?: number; oldestQueuedMs?: number; reconciliationRequired?: number };

let alertSink: { notify(entry: { timestamp: string; level: "info" | "warn" | "error"; event: string } & Record<string, unknown>): void } | undefined;
/** Sends later warning and error events to an operator webhook as well as the log. */
export function configureAlerts(sink: typeof alertSink) { alertSink = sink; }

/** Intentionally records service counters without request data or error bodies. */
export function hostedEvent(event: HostedEvent, measurement: Measurement = {}) {
  const level = event === "database_unavailable" || event === "maintenance_failure" || event === "artifact_retention_failure" ||
    event === "backup_failure" || event === "queue_monitor_failure" || event === "budget_monitor_failure" || event === "publication_monitor_failure" || (measurement.status ?? 0) >= 500 ? "error"
    : event === "jobs_need_attention" || event === "queue_delay" || event === "budget_attention" || event === "publication_attention" || event === "publication_failure" || (event === "model_request" && measurement.outcome !== "ok") ? "warn" : "info";
  const record = { timestamp: new Date().toISOString(), level, event, ...measurement } as const, entry = JSON.stringify(record);
  if (level !== "info") { try { alertSink?.notify(record); } catch { /* Alerting never changes the logged outcome. */ } }
  if (level === "error") console.error(entry);
  else if (level === "warn") console.warn(entry);
  else console.log(entry);
}
