import type { ExecutionState, ProtocolReasonCode, RunEvent, VerificationStatus } from "../../protocol";

export type QueueStatus = "queued" | "leased" | "running" | "cancel_requested" | "reconciliation_required" | "completed" | "failed" | "cancelled";
export type SubmitJobInput = {
  runId: string;
  expectedRunRevision: number;
  idempotencyKey: string;
  executionMode: "local" | "cloud";
  deadlineSeconds?: number;
  expectedTemplateRevision?: number;
};
export type StagedRunPreview = { templateRevision: number; runnerId: string; alias: string; baseSha: string; model: string; sharing: "metadata-only" | "approved-source"; deadlineSeconds: number };
/** Customer projection deliberately omits authority, private execution commands,
 * admission session identity and lease credentials. */
export type HostedJob = {
  id: string;
  tenantId: string;
  workspaceId: string;
  projectId: string;
  runId: string;
  runRevision: number;
  queueStatus: QueueStatus;
  executionMode: "local";
  revision: number;
  attemptCount: number;
  currentAttemptId: string | null;
  cancellationRequested: boolean;
  workflowPhase: string | null;
  verification: ExecutionState["verification"];
  runnerOutcome?: ExecutionState["runnerOutcome"];
  lastEventCursor: number;
  deadlineAt: string;
  createdAt: string;
  updatedAt: string;
};
export type HostedJobEvent = { jobId: string; cursor: number; attemptId: string; sequence: number; type: RunEvent["type"]; payload: Readonly<Record<string, unknown>>; acceptedAt: string };
export type JobSupportDetails = {
  schemaVersion: 1;
  jobId: string;
  runId: string;
  queueStatus: QueueStatus;
  executionMode: "local" | "cloud";
  attemptCount: number;
  cancellationRequested: boolean;
  phase: Extract<RunEvent, { type: "progress" }>["phase"] | null;
  outcome: NonNullable<ExecutionState["runnerOutcome"]> | null;
  verification: { status: VerificationStatus | null; reasonCodes: ProtocolReasonCode[] };
  createdAt: string;
  updatedAt: string;
  deadlineAt: string;
  omittedEvents: number;
  events: {
    cursor: number;
    type: RunEvent["type"];
    acceptedAt: string;
    phase?: Extract<RunEvent, { type: "progress" }>["phase"];
    reason?: Extract<RunEvent, { type: "failed" | "cancelled" }>["reason"];
  }[];
};
export type JobAdmission = { job: HostedJob; duplicate: boolean };
export interface HostedSchedulingTransaction {
  submitJob(input: SubmitJobInput): Promise<JobAdmission>;
  previewStagedRun(runId: string): Promise<StagedRunPreview>;
  getJob(id: string): Promise<HostedJob>;
  listJobs(runId?: string): Promise<HostedJob[]>;
  listJobEvents(jobId: string, afterCursor?: number, limit?: number): Promise<HostedJobEvent[]>;
  supportDetails(jobId: string): Promise<JobSupportDetails>;
  cancelJob(id: string, expectedRevision: number): Promise<HostedJob>;
}
