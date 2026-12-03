import type { Project, Run } from "../types";
import type { TextGenerator } from "../text-model";
import type { executeProject } from "../project-execution";

export type RepositoryPersistenceReceipt = { entity: "run" | "project"; id: string; operation: "create" | "update"; revision: number };
/** A pending receipt means the live change exists, but its persistence drain has not succeeded. */
export type Versioned<T> = T & { revision: number; pendingPersistence?: Readonly<RepositoryPersistenceReceipt> };
export type RunAdmissionKey = "id" | "projectId" | "projectName" | "kind" | "task" | "createdAt" | "settings" | "baseSha" | "branch" | "worktree" | "comparisonBranch" | "sourceSnapshotId" | "validationRuntime" | "validationSetup";
export type RunPatch = Partial<Omit<Run, RunAdmissionKey | "revision">>;
export type ProjectPatch = Partial<Omit<Project, "id" | "namespace" | "createdAt">>;
export interface RunRepository {
  /** Local compare-and-set covers repository writes; legacy live mutations remain a compatibility boundary. */
  get(id: string): Promise<Versioned<Run> | undefined>;
  list(projectId?: string): Promise<Versioned<Run>[]>;
  create(record: Run): Promise<Versioned<Run>>;
  update(id: string, expectedRevision: number, patch: RunPatch): Promise<Versioned<Run>>;
}
export interface ProjectRepository {
  get(id: string): Promise<Versioned<Project> | undefined>;
  list(): Promise<Versioned<Project>[]>;
  create(record: Project): Promise<Versioned<Project>>;
  update(id: string, expectedRevision: number, patch: ProjectPatch): Promise<Versioned<Project>>;
}
export interface ArtifactStore {
  /** Compatibility paths are lexical; read/write also enforce filesystem containment. */
  root(runId: string): string;
  resolve(runId: string, relative: string): string;
  read(runId: string, relative: string): Promise<Uint8Array>;
  write(runId: string, relative: string, content: string | Uint8Array): Promise<void>;
}
export interface SecretResolver { resolve(reference: string): Promise<string | undefined>; }
export interface ModelClient { generate: TextGenerator; }
export interface GitProvider { run(cwd: string, args: string[], signal?: AbortSignal): Promise<string>; }
export interface CheckExecutor { execute: typeof executeProject; }
export interface RunEventSink {
  append(runId: string, event: Run["events"][number], options?: { expectedRevision?: number; immediate?: boolean; alreadyRecorded?: boolean }): Promise<Versioned<Run>>;
}
/** Standalone compatibility drain; hosted adapters will persist entity operations themselves. */
export interface PersistencePort { flush(run?: Run): Promise<void>; schedule(delayMs?: number): void; }
export interface ExecutionPorts {
  runs: RunRepository; projects: ProjectRepository; artifacts: ArtifactStore; secrets: SecretResolver;
  model: ModelClient; git: GitProvider; checks: CheckExecutor; events: RunEventSink; persistence: PersistencePort;
}
export class RepositoryConflictError extends Error {
  readonly code = "repository_conflict";
  constructor(readonly entity: "run" | "project", readonly id: string, readonly expectedRevision: number | null, readonly actualRevision: number | null) {
    super(`${entity} ${id} changed or already exists: expected revision ${expectedRevision ?? "absent"}, actual ${actualRevision ?? "absent"}. Reload the entity before retrying.`);
    this.name = "RepositoryConflictError";
  }
}
export class RepositoryInvariantError extends Error {
  readonly code = "immutable_admission";
  constructor(message: string) { super(message); this.name = "RepositoryInvariantError"; }
}
/** Do not replay the mutation: read its applied revision and retry PersistencePort.flush instead. */
export class RepositoryPersistenceError extends Error {
  readonly code = "repository_persistence_pending";
  readonly changeApplied = true;
  readonly receipt: Readonly<RepositoryPersistenceReceipt>;
  constructor(receipt: RepositoryPersistenceReceipt, cause: unknown) {
    super(`${receipt.entity} ${receipt.id} ${receipt.operation} is applied at revision ${receipt.revision}, but persistence has not completed. Reload the entity and retry the persistence flush before continuing.`, { cause });
    this.name = "RepositoryPersistenceError";
    this.receipt = Object.freeze({ ...receipt });
  }
}
