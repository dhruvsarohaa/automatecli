export type Command = { command: string; args: string[] };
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
  engineRegistry?: EngineRegistrySettings;
  codingConnection?: CodingConnection;
  accountExecutables?: Partial<Record<AccountTool, Command>>;
  memoryMode?: "local" | "hybrid";
  planningModel?: string;
  reviewMode?: "selected-model" | "greptile";
  aiderArchitect?: boolean;
  editorModel?: string;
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
};
export type ReadinessItem = { id: string; name: string; status: "ready" | "warning" | "action_required"; detail: string; action?: string; url?: string };
export type ReadinessReport = { checkedAt: string; ready: boolean; items: ReadinessItem[] };
export type MemoryReceipt = { id: string; kind: "outcome" | "accepted" | "diagnostic"; status: "local" | "pending" | "synced"; createdAt: string; attempts: number; episodeId?: string; error?: string; reviewError?: string; nextRetryAt?: string };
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
export type Run = {
  metrics?: import("./run-metrics").RunMetrics;
  revision?: number;
  snapshotRevision?: number;
  id: string; projectId: string; projectName: string; task: string; createdAt: string; updatedAt: string;
  status: RunStatus; phases: Phase[]; attempt: number; branch: string; worktree: string;
  baseSha: string; candidateSha: string; reviewedSha: string; settings: Settings;
  facts: Fact[]; findings: Finding[]; checks: CheckResult[]; diff: string; changedFiles: string[];
  events: { at: string; phase: PhaseId; message: string }[]; error?: string; reviewError?: string; memoryNote?: string;
  comparisonBranch?: string; originalDirty?: boolean; memoryReceipts?: MemoryReceipt[];
  baseline?: { startedAt: string; completedAt?: string; checks: CheckResult[]; plan: Command[] };
  validationRuntime?: Project["runtime"];
  snapshotId?: string;
  implementationPlan?: string;
  implementationPhases?: ImplementationPhase[];
  phaseResume?: { index: number; attempt: number; identity: string; receiptId: string };
  currentPhaseIndex?: number;
  contextPacket?: { text: string; files: string[]; characters: number; policy: string; checks: { passed: number; failed: number }; createdAt: string };
};
export type StoreData = { settings: Settings; projects: Project[]; runs: Run[]; tombstones?: FactTombstone[]; revision?: number; runPage?: { total: number; offset: number; limit: number; hasMore: boolean }; persistence?: { status: "healthy" | "error"; error?: string; lastSavedAt?: string; measurements?: import("./run-metrics").OperationStats } };
export type EngineStatus = { id: string; name: string; ready: boolean; detail: string };
export type { ProjectOverview } from "./project-overview";
export type { MemoryTimelineItem, MemoryTimelineResult } from "./memory-timeline";
export type { RunComparisonResult, RunSideComparison, DayGroup } from "./history-summary";



