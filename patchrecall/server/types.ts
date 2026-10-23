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
  reviewPolicy?: "required" | "best_effort";
  engineRegistry?: EngineRegistrySettings;
};
export type Project = {
  id: string; name: string; path: string; namespace: string;
  baseBranch: string; language: string; setup: Command[]; checks: Command[]; createdAt: string;
  sourceUrl?: string; managed?: boolean; autoConfigure?: boolean;
  runtime?: { mode: "host" | "container"; image?: string; toolchain: string; requirements: string[]; notes: string[] };
  readiness?: ReadinessReport;
  pinnedMemories?: string[];
};
export type ReadinessItem = { id: string; name: string; status: "ready" | "warning" | "action_required"; detail: string; action?: string; url?: string };
export type ReadinessReport = { checkedAt: string; ready: boolean; items: ReadinessItem[] };
export type MemoryReceipt = { id: string; kind: "outcome" | "accepted" | "diagnostic"; status: "pending" | "synced"; createdAt: string; attempts: number; episodeId?: string; error?: string; nextRetryAt?: string };
export type PhaseId = "prepare" | "diagnose" | "recall" | "edit" | "validate" | "review" | "remember";
export type Phase = { id: PhaseId; status: "pending" | "running" | "done" | "failed" | "skipped"; detail: string };
export type Fact = {
  uuid: string;
  fact: string;
  source: string[];
  validAt?: string;
  invalidAt?: string;
  kind?: "accepted" | "checked" | "diagnostic";
  commitSha?: string;
  acceptance?: "explicit_user_acceptance" | "automatic_candidate_check";
};
export type FactTombstone = { uuid: string; namespace: string; deletedAt: string };
export type Finding = { id: string; file: string; line?: number; severity: string; body: string };
export type DiagnosticObservation = { message: string; file?: string; line?: number; column?: number; outputLine: number; sourceText: string };
export type CheckResult = { command: Command; code: number | null; output: string; at: string; error?: string; observations?: DiagnosticObservation[]; commitSha?: string; treeHash?: string };
export type RunStatus = "running" | "awaiting_fix" | "awaiting_memory" | "completed" | "blocked" | "failed" | "cancelled";
export type Run = {
  kind?: "change" | "ask";
  answer?: string;
  reviewError?: string;
  id: string; projectId: string; projectName: string; task: string; createdAt: string; updatedAt: string;
  status: RunStatus; phases: Phase[]; attempt: number; branch: string; worktree: string;
  baseSha: string; candidateSha: string; reviewedSha: string; settings: Settings;
  facts: Fact[]; findings: Finding[]; checks: CheckResult[]; diff: string; changedFiles: string[];
  events: { at: string; phase: PhaseId; message: string }[]; error?: string; memoryNote?: string;
  comparisonBranch?: string; originalDirty?: boolean; memoryReceipts?: MemoryReceipt[];
  baseline?: { startedAt: string; completedAt?: string; checks: CheckResult[]; plan: Command[] };
  validationRuntime?: Project["runtime"];
  snapshotId?: string;
};
export type StoreData = { settings: Settings; projects: Project[]; runs: Run[]; tombstones?: FactTombstone[] };
export type EngineStatus = { id: string; name: string; ready: boolean; detail: string };
export type { ProjectOverview } from "./project-overview";
export type { MemoryTimelineItem, MemoryTimelineResult } from "./memory-timeline";
export type { RunComparisonResult, RunSideComparison, DayGroup } from "./history-summary";



