export type Command = { command: string; args: string[]; restartPolicy?: "rerun" | "manual"; runnerCapability?: import("./security-evidence").FindingCheckCapability };
export type EngineRegistrySettings = {
  repair?: string;
  review?: string;
  memory?: string;
};
export type Settings = {
  aider: Command; greptile: Command; python: Command;
  model: string; memoryProvider: "gemini" | "openai" | "compatible";
  memoryModel: string; embeddingModel: string; rerankerModel: string;
  memoryBaseUrl: string; embeddingBaseUrl: string;
  maxAttempts: number; timeoutSeconds: number;
  phaseTimeoutSeconds?: Record<string, number>;
  modelCapacity?: import("./model-capacity").ModelCapacityConfiguration;
  engineRegistry?: EngineRegistrySettings;
  codingConnection?: CodingConnection;
  accountExecutables?: Partial<Record<AccountTool, Command>>;
  memoryMode?: "local" | "hybrid";
  graphRecall?: boolean;
  planningModel?: string;
  reviewMode?: "selected-model" | "greptile";
  aiderArchitect?: boolean;
  editorModel?: string;
  reviewPolicy?: "required" | "best_effort";
  codingBaseUrl?: string;
  modelReview?: { baseUrl: string; model: string };
  memoryPolicy?: "required" | "optional" | "local_only";
  learning?: { enabled: boolean };
};
export type AccountTool = "codex" | "claude" | "antigravity";
export type CodingConnection = {
  mode: "api" | "local" | "account";
  provider: "openai" | "anthropic" | "gemini" | "openrouter" | "compatible" | "ollama";
  baseUrl?: string;
  tool?: AccountTool;
  executable?: Command;
};
export type Project = {
  revision?: number;
  id: string; name: string; path: string; namespace: string;
  baseBranch: string; language: string; setup: Command[]; checks: Command[]; createdAt: string;
  sourceUrl?: string; managed?: boolean; autoConfigure?: boolean;
  runtime?: { mode: "host" | "container"; image?: string; toolchain: string; requirements: string[]; notes: string[] };
  readiness?: ReadinessReport;
  pinnedMemories?: string[];
  visibility?: "public" | "private" | "unknown";
  contextPolicy?: "local-only" | "scoped" | "public";
  contextPaths?: string[];
  allowHostedReview?: boolean;
  smartContext?: boolean;
  source?: ProjectSource;
  capabilities?: ProjectCapabilities;
  folder?: { rootIdentity: string; snapshotId: string; snapshots: FolderSnapshot[] };
};
export type ProjectSource = {
  kind: "local_git" | "remote_git" | "local_folder";
  location: string;
  ownership: "user" | "application" | "unknown";
  provider?: "github";
  initialRevision?: string;
};
export type FolderFile = { path: string; bytes: number; sha256: string; mode: number };
export type FolderInspection = {
  id: string; root: string; fingerprint: string; inspectedAt: string; expiresAt: string;
  files: FolderFile[]; excluded: { path: string; reason: string }[]; blockers: string[];
  totalBytes: number; configuration: Pick<Project, "language" | "setup" | "checks" | "runtime">;
  existingProjectId?: string; existingProjectName?: string; existingSnapshotId?: string;
};
export type FolderSnapshot = { id: string; path: string; manifestPath: string; revision: string; fingerprint: string; createdAt: string };
export type FolderManifest = {
  version: 1; snapshotId: string; projectId: string; root: string; rootIdentity: string;
  fingerprint: string; inspectedAt: string; createdAt: string; revision: string;
  files: FolderFile[]; excluded: { path: string; reason: string }[];
};
export type FolderApplyResult = { status: "applied" | "conflict" | "partial" | "restored"; candidateSha: string; snapshotId: string; at: string; applied: string[]; conflicts: { path: string; reason: string }[]; backupDirectory?: string };
export type Capability = {
  status: "ready" | "needs_action" | "not_checked" | "unavailable";
  detail: string;
  action?: "check" | "settings" | "engines";
};
export type ProjectCapabilities = {
  inspection: Capability; repair: Capability; review: Capability; memory: Capability; publication: Capability;
};
export type ImportOperation = {
  id: string; source: { path?: string; url?: string };
  status: "running" | "completed" | "cancelled" | "failed" | "interrupted";
  startedAt: string; updatedAt: string; projectId?: string; error?: string;
  staging?: { path: string; ownership: "application" };
};
export type ReadinessItem = { id: string; name: string; status: "ready" | "warning" | "action_required" | "not_checked"; detail: string; action?: string; url?: string };
export type ReadinessReport = {
  checkedAt: string; ready: boolean; items: ReadinessItem[];
  scope?: "inspection" | "repair";
  inspection?: { ready: boolean; revision?: string };
  policy?: { review: "required" | "best_effort" | "skipped"; memory: "required" | "transient_fallback" | "optional" | "local_only" };
};
export type MemoryReceipt = { id: string; kind: "outcome" | "accepted" | "diagnostic"; status: "local" | "pending" | "synced" | "local_only"; createdAt: string; attempts: number; episodeId?: string; error?: string; nextRetryAt?: string };
export type PhaseId = "prepare" | "diagnose" | "recall" | "plan" | "edit" | "validate" | "review" | "remember";
export type Phase = { id: PhaseId; status: "pending" | "running" | "done" | "failed" | "skipped"; detail: string };
export type ImplementationPhase = {
  executions?: import("./phase-execution").ExecutionReceipt[];
  id?: string;
  number: number;
  title: string;
  description: string;
  status: "pending" | "building" | "completed" | "applied" | "validating" | "verified" | "failed" | "cancelled" | "no-change-needed";
  dependencies?: string[];
  acceptanceCriteria?: string[];
  permittedFiles?: string[];
  attempts?: { attempt: number; operation: "direct" | "format-correction"; status: ImplementationPhase["status"]; startedAt: string; finishedAt?: string; elapsedMs?: number; error?: string; reason?: string; files?: string[] }[];
  validation?: { candidateSha: string; checks: number; passed: boolean; at: string };
  error?: string;
};
export type Fact = {
  uuid: string;
  fact: string;
  source: string[];
  validAt?: string;
  invalidAt?: string;
  kind?: "accepted" | "checked" | "diagnostic" | "context" | "test" | "preference" | "intent";
  commitSha?: string;
  acceptance?: "explicit_user_acceptance" | "automatic_candidate_check";
};
export type FactTombstone = { uuid: string; namespace: string; deletedAt: string };
export type Finding = { id: string; file: string; line?: number; severity: string; body: string };
export type DiagnosticObservation = { message: string; file?: string; line?: number; column?: number; outputLine: number; sourceText: string };
export type CheckResult = { command: Command; code: number | null; output: string; at: string; error?: string; observations?: DiagnosticObservation[]; commitSha?: string; treeHash?: string };
export type RunStatus = "running" | "awaiting_fix" | "awaiting_memory" | "completed" | "blocked" | "failed" | "cancelled";
export type IntegrityFlag = { file: string; kind: "test_deleted" | "test_renamed" | "assertions_removed" | "tests_skipped" | "test_config_changed"; reason: string };
export type CandidateIntegrity = { baseSha: string; candidateSha: string; flags: IntegrityFlag[] };
export type VerifyVerdict = { status: "verified" | "needs_attention" | "blocked"; reasons: string[] };
/** Judgement of an existing patch: run.baseSha is the base, run.candidateSha the resolved head. */
/** Which reviewer judged a verify run: one on this machine, the app's hosted one by explicit opt-in, or whatever the saved settings say. */
export type ReviewerKind = "local" | "hosted" | "saved-settings";
/** Recorded in the evidence. The endpoint is a host (and port) only: never a path, a query or a key. */
export type ReviewerRecord = { kind: ReviewerKind; engine: string | null; model: string | null; endpointHost: string | null };
export type VerifyState = { headRef: string; baseRef?: string; diffSha256?: string; integrity: IntegrityFlag[]; reviewEngine?: string; reviewerKind?: ReviewerKind; reviewer?: ReviewerRecord; reviewHint?: string; reviewerUnavailable?: boolean; verdict?: VerifyVerdict };
export type Run = {
  metrics?: import("./run-metrics").RunMetrics;
  revision?: number;
  snapshotRevision?: number;
  sourceSnapshotId?: string;
  folderApply?: FolderApplyResult;
  kind?: "change" | "ask" | "verify";
  /** The draft pull request opened from this run's candidate, once the user has approved and published it. */
  contribution?: import("./contribution").Contribution;
  /** A follow-up run starts from the commit on its parent run's pull request and can add one commit to it. */
  followUpOf?: string;
  contributionUpdate?: { sha: string; at: string };
  /** The source candidate whose final publication commit this verification judges. */
  publicationOf?: string;
  verify?: VerifyState;
  /** Deterministic integrity inspection bound to the complete base-to-candidate diff. Missing on legacy runs. */
  integrity?: CandidateIntegrity;
  answer?: string;
  reviewEvidence?: { engine: string; model?: string; endpoint?: string; commit: string; coverage: "complete" | "incomplete"; files: string[]; summary?: string; reason?: string; modelCall?: import("./model-scheduler").ModelCallTelemetry };
  recallStatus?: "recalled" | "unavailable" | "disabled";
  id: string; projectId: string; projectName: string; task: string; createdAt: string; updatedAt: string;
  status: RunStatus; phases: Phase[]; attempt: number; branch: string; worktree: string;
  baseSha: string; candidateSha: string; reviewedSha: string; settings: Settings;
  facts: Fact[]; findings: Finding[]; checks: CheckResult[]; diff: string; changedFiles: string[];
  events: { at: string; phase: PhaseId; message: string }[]; error?: string; reviewError?: string; memoryNote?: string;
  comparisonBranch?: string; originalDirty?: boolean; memoryReceipts?: MemoryReceipt[];
  baseline?: { startedAt: string; completedAt?: string; checks: CheckResult[]; plan: Command[] };
  validationRuntime?: Project["runtime"];
  validationSetup?: Command[];
  snapshotId?: string;
  implementationPlan?: string;
  implementationPhases?: ImplementationPhase[];
  phaseResume?: { index: number; attempt: number; identity: string; receiptId: string };
  executionRecovery?: import("./run-recovery").ExecutionRecovery;
  currentPhaseIndex?: number;
  contextPacket?: { text: string; files: string[]; characters: number; policy: string; checks: { passed: number; failed: number }; createdAt: string };
};
export type StoreData = { schemaVersion?: number; settings: Settings; projects: Project[]; runs: Run[]; tombstones?: FactTombstone[]; imports?: ImportOperation[]; revision?: number; recovery?: { restoredFrom: string; preservedState?: string; reason: string }; runPage?: { total: number; offset: number; limit: number; hasMore: boolean }; persistence?: { status: "healthy" | "error"; error?: string; lastSavedAt?: string; measurements?: import("./run-metrics").OperationStats } };
/** One row of "Check all engines". `state` is what the row means: "ready" only when the essential thing was tested, "not_checked" when the tool is
 * there but a test would cost money or was not run, "not_ready" when something is wrong. `ready` is true only for "ready". */
export type EngineStatus = { id: string; name: string; ready: boolean; state: "ready" | "not_checked" | "not_ready"; detail: string };
export type { ProjectOverview } from "./project-overview";
export type { MemoryTimelineItem, MemoryTimelineResult } from "./memory-timeline";
export type { RunComparisonResult, RunSideComparison, DayGroup } from "./history-summary";



