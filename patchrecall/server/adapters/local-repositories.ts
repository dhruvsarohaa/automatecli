import type { Store } from "../store";
import type { Project, Run, StoreData } from "../types";
import { storeSchemaIssues } from "../store-schema";
import { RepositoryConflictError, RepositoryInvariantError, RepositoryPersistenceError, type ProjectPatch, type ProjectRepository, type RepositoryPersistenceReceipt, type RunPatch, type RunRepository, type Versioned } from "../ports";
import { runAdmissionDigest, sealRunConfiguration } from "../domain/run-configuration";

const mutableRunKeys = new Set(["metrics", "snapshotRevision", "folderApply", "contribution", "followUpOf", "contributionUpdate", "verify", "integrity", "publicationOf", "answer", "reviewEvidence", "recallStatus", "updatedAt", "status", "phases", "attempt", "candidateSha", "reviewedSha", "facts", "findings", "checks", "diff", "changedFiles", "events", "error", "reviewError", "memoryNote", "originalDirty", "memoryReceipts", "baseline", "snapshotId", "implementationPlan", "implementationPhases", "phaseResume", "executionRecovery", "currentPhaseIndex", "contextPacket"]);
const mutableProjectKeys = new Set(["name", "path", "baseBranch", "language", "setup", "checks", "sourceUrl", "managed", "autoConfigure", "runtime", "readiness", "pinnedMemories", "visibility", "contextPolicy", "contextPaths", "allowHostedReview", "smartContext", "source", "capabilities", "folder"]);
export function detached<T extends Run | Project>(record: T): Versioned<T> {
  const result = structuredClone(record) as Versioned<T>; result.revision = revisionOf(record);
  if ("settings" in result) sealRunConfiguration(result as Run);
  return result;
}
export function revisionOf(record: Run | Project): number {
  const value = (record as Run).revision ?? 0;
  if (!Number.isSafeInteger(value) || value < 0) throw Error("Entity revision is invalid; recover its saved state before updating it.");
  return value;
}
export class LocalRepositoryCoordinator {
  private tail: Promise<unknown> = Promise.resolve();
  private admitted = new Map<string, { digest: string; checkPlan: boolean }>();
  private identities = new WeakMap<Run, string>();
  private pending = new Map<string, RepositoryPersistenceReceipt>();
  constructor(readonly store: Store) { for (const run of store.data.runs) this.track(run); }
  track(run: Run) { sealRunConfiguration(run); const checkPlan = Boolean(run.baseline?.plan); this.admitted.set(run.id, { digest: runAdmissionDigest(run, checkPlan), checkPlan }); this.identities.set(run, run.id); }
  assertAdmission(run: Run) {
    const originalId = this.identities.get(run);
    if (originalId !== undefined && originalId !== run.id) throw new RepositoryInvariantError("A live run changed its immutable identity.");
    const expected = this.admitted.get(run.id);
    if (expected !== undefined && expected.digest !== runAdmissionDigest(run, expected.checkPlan)) throw new RepositoryInvariantError(`Run ${run.id} changed immutable admission fields or its saved check plan. Its original admission must be preserved.`);
    if (expected === undefined) this.track(run);
  }
  assertAllAdmissions() { for (const run of this.store.data.runs) this.assertAdmission(run); }
  snapshot<T extends Run | Project>(record: T): Versioned<T> {
    const result = detached(record), entity = "settings" in record ? "run" : "project";
    const receipt = this.pending.get(`${entity}:${record.id}`);
    if (receipt) result.pendingPersistence = Object.freeze({ ...receipt });
    return result;
  }
  /** Store drains can fail after replacing primary state; retain explicit pending receipts rather than roll back committed data. */
  async persist(receipt: RepositoryPersistenceReceipt, participant?: Run): Promise<void> {
    this.pending.set(`${receipt.entity}:${receipt.id}`, receipt);
    try { await this.flush(participant); }
    catch (error) { throw new RepositoryPersistenceError(receipt, error); }
  }
  async flush(participant?: Run): Promise<void> {
    this.store.assertWritable(); this.assertAllAdmissions();
    await this.store.save(participant);
    this.pending.clear();
  }
  serialize<T>(action: () => Promise<T>): Promise<T> {
    const task = this.tail.catch(() => {}).then(action); this.tail = task; return task;
  }
  validate(data: StoreData) {
    const errors = storeSchemaIssues(data); if (errors.length) throw Error(`Invalid entity change: ${errors.join("; ")}`);
  }
}
const coordinators = new WeakMap<Store, LocalRepositoryCoordinator>();
export function coordinatorFor(store: Store) {
  let coordinator = coordinators.get(store); if (!coordinator) { coordinator = new LocalRepositoryCoordinator(store); coordinators.set(store, coordinator); } return coordinator;
}
function validatePatch(patch: unknown, keys: Set<string>, entity: string) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw Error("An entity patch must be an object; whole-state replacement is unsupported.");
  for (const key of Object.keys(patch)) if (!keys.has(key)) throw new RepositoryInvariantError(`${entity} patch cannot replace admission field or unknown property ${key}.`);
}
export class LocalRunRepository implements RunRepository {
  constructor(private coordinator: LocalRepositoryCoordinator) {}
  async get(id: string) { const record = this.coordinator.store.data.runs.find(run => run.id === id); if (!record) return undefined; this.coordinator.assertAdmission(record); return this.coordinator.snapshot(record); }
  async list(projectId?: string) { return this.coordinator.store.data.runs.filter(run => projectId === undefined || run.projectId === projectId).map(run => { this.coordinator.assertAdmission(run); return this.coordinator.snapshot(run); }); }
  async create(record: Run) {
    const input = structuredClone(record);
    return this.coordinator.serialize(async () => {
      const store = this.coordinator.store; store.assertWritable(); this.coordinator.assertAllAdmissions();
      const prior = store.data.runs.find(run => run.id === input.id); if (prior) throw new RepositoryConflictError("run", input.id, null, revisionOf(prior));
      if (!store.data.projects.some(project => project.id === input.projectId)) throw Error("A run must belong to an existing project in this Store.");
      if (input.kind !== "ask" && !input.baseline?.plan) throw Error("A newly admitted code run requires its immutable configured check plan.");
      const next = { ...input, revision: 0 }; this.coordinator.validate({ ...store.data, runs: [next, ...store.data.runs] });
      store.data.runs.unshift(next); this.coordinator.track(next);
      await this.coordinator.persist({ entity: "run", id: next.id, operation: "create", revision: 0 }, next); return this.coordinator.snapshot(next);
    });
  }
  async update(id: string, expectedRevision: number, patch: RunPatch) {
    validatePatch(patch, mutableRunKeys, "Run"); const input = structuredClone(patch);
    return this.coordinator.serialize(async () => {
      const store = this.coordinator.store; store.assertWritable(); this.coordinator.assertAllAdmissions();
      const record = store.data.runs.find(run => run.id === id);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !record || revisionOf(record) !== expectedRevision) throw new RepositoryConflictError("run", id, expectedRevision, record ? revisionOf(record) : null);
      const next = { ...record, ...input, revision: expectedRevision + 1 }; this.coordinator.assertAdmission(next);
      this.coordinator.validate({ ...store.data, runs: store.data.runs.map(run => run.id === id ? next : run) });
      const { baseline, ...outcomes } = input;
      if (Object.hasOwn(input, "baseline")) {
        if (record.kind !== "ask" && record.baseline?.plan && baseline) {
          const { plan: _plan, ...baselineOutcomes } = baseline;
          for (const key of Object.keys(record.baseline)) if (key !== "plan" && !Object.hasOwn(baselineOutcomes, key)) delete (record.baseline as unknown as Record<string, unknown>)[key];
          Object.assign(record.baseline, baselineOutcomes);
        } else record.baseline = baseline;
      }
      Object.assign(record, outcomes, { revision: next.revision }); sealRunConfiguration(record);
      await this.coordinator.persist({ entity: "run", id, operation: "update", revision: next.revision }, record); return this.coordinator.snapshot(record);
    });
  }
}
export class LocalProjectRepository implements ProjectRepository {
  constructor(private coordinator: LocalRepositoryCoordinator) {}
  async get(id: string) { const record = this.coordinator.store.data.projects.find(project => project.id === id); return record ? this.coordinator.snapshot(record) : undefined; }
  async list() { return this.coordinator.store.data.projects.map(project => this.coordinator.snapshot(project)); }
  async create(record: Project) {
    const input = structuredClone(record);
    return this.coordinator.serialize(async () => {
      const store = this.coordinator.store; store.assertWritable(); this.coordinator.assertAllAdmissions();
      const prior = store.data.projects.find(project => project.id === input.id); if (prior) throw new RepositoryConflictError("project", input.id, null, revisionOf(prior));
      const next = { ...input, revision: 0 }; this.coordinator.validate({ ...store.data, projects: [...store.data.projects, next] });
      store.data.projects.push(next);
      await this.coordinator.persist({ entity: "project", id: next.id, operation: "create", revision: 0 }); return this.coordinator.snapshot(next);
    });
  }
  async update(id: string, expectedRevision: number, patch: ProjectPatch) {
    validatePatch(patch, mutableProjectKeys, "Project"); const input = structuredClone(patch);
    return this.coordinator.serialize(async () => {
      const store = this.coordinator.store; store.assertWritable(); this.coordinator.assertAllAdmissions();
      const record = store.data.projects.find(project => project.id === id);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !record || revisionOf(record) !== expectedRevision) throw new RepositoryConflictError("project", id, expectedRevision, record ? revisionOf(record) : null);
      const next = { ...record, ...input, revision: expectedRevision + 1 }; this.coordinator.validate({ ...store.data, projects: store.data.projects.map(project => project.id === id ? next : project) });
      Object.assign(record, next);
      await this.coordinator.persist({ entity: "project", id, operation: "update", revision: next.revision }); return this.coordinator.snapshot(record);
    });
  }
}
