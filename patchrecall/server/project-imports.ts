import { randomUUID } from "node:crypto";
import type { Store } from "./store";
import { RepositoryConnector, filesystemIdentity, githubUrl } from "./projects";
import { inspectReadiness } from "./readiness";
import { redact } from "./process";
import type { ImportOperation, Project } from "./types";

export class ProjectImports {
  private active = new Map<string, { controller: AbortController; task?: Promise<void> }>();
  constructor(private store: Store, private connector: RepositoryConnector, private onConnected?: (project: Project, signal: AbortSignal) => Promise<void>) {}

  async start(input: ImportOperation["source"]): Promise<ImportOperation> {
    // Validate before persisting: credential-bearing URLs never enter operation history.
    if (Boolean(input.path) === Boolean(input.url)) throw new Error("Choose one GitHub URL or one local directory.");
    const source = input.url ? { url: githubUrl(input.url).url } : { path: input.path!.trim() };
    const current = (this.store.data.imports || []).find(operation => operation.status === "running");
    if (current) {
      const same = source.url ? source.url === current.source.url : !!current.source.path && filesystemIdentity(source.path!) === filesystemIdentity(current.source.path);
      if (same) return current;
      throw new Error("Another project connection is running. Wait for it or cancel it first.");
    }
    const at = new Date().toISOString();
    const operation: ImportOperation = { id: randomUUID(), source, status: "running", startedAt: at, updatedAt: at };
    // Register synchronously before awaiting persistence so concurrent starts cannot race.
    (this.store.data.imports ||= []).unshift(operation);
    const controller = new AbortController();
    const active: { controller: AbortController; task?: Promise<void> } = { controller };
    this.active.set(operation.id, active);
    const persisted = this.store.save();
    active.task = persisted.then(() => this.run(operation, controller.signal)).catch(() => {
      operation.status = "failed"; operation.error = "Import could not be persisted.";
    }).finally(() => { this.active.delete(operation.id); });
    await persisted;
    return operation;
  }

  async wait(id: string) { await this.active.get(id)?.task; return this.store.data.imports?.find(operation => operation.id === id); }

  async cancel(id: string): Promise<ImportOperation> {
    const operation = this.store.data.imports?.find(operation => operation.id === id);
    if (!operation) throw new Error("Connection not found.");
    if (operation.status !== "running") return operation;
    this.active.get(id)?.controller.abort();
    operation.status = "cancelled";
    operation.updatedAt = new Date().toISOString();
    await this.store.save();
    await this.active.get(id)?.task;
    return operation;
  }

  async shutdown() { await Promise.all([...this.active.keys()].map(id => this.cancel(id))); }

  private async run(operation: ImportOperation, signal: AbortSignal) {
    try {
      signal.throwIfAborted();
      const project = await this.connector.connect(operation.source, signal, async staging => {
        operation.staging = { path: staging, ownership: "application" };
        await this.store.save();
      });
      signal.throwIfAborted();
      // Path identity also finds pre-migration projects whose namespaces used lowercased paths.
      const existing = this.store.data.projects.find(item => item.namespace === project.namespace || filesystemIdentity(item.path) === filesystemIdentity(project.path));
      const selected = existing || project;
      const readiness = await inspectReadiness(selected, signal);
      signal.throwIfAborted();
      selected.source ||= project.source;
      selected.readiness = readiness;
      await this.onConnected?.(selected, signal);
      signal.throwIfAborted();
      if (!existing) this.store.data.projects.push(selected);
      operation.projectId = selected.id;
      operation.status = "completed";
    } catch (error) {
      operation.status = signal.aborted ? "cancelled" : "failed";
      operation.error = signal.aborted ? "Connection cancelled. Your original project was not changed." : redact((error as Error).message).slice(-2000);
    } finally {
      operation.updatedAt = new Date().toISOString();
      try { await this.store.save(); }
      catch (error) { operation.status = "failed"; operation.error = "The connection result could not be saved. " + redact((error as Error).message); }
      this.active.delete(operation.id);
    }
  }
}
