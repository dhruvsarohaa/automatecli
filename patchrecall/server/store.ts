import "./env";
import { mkdir, readFile, writeFile, rename, chmod, unlink, open, readdir, copyFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Settings, StoreData } from "./types";
import type { Run } from "./types";
import { interruptImplementation } from "./implementation-plan";
import { redact } from "./process";
import { addTiming, beginTiming, emptyStats } from "./run-metrics";
import { projectSource } from "./project-capabilities";

import { fileURLToPath } from "node:url";

const serverDir = path.dirname(fileURLToPath(import.meta.url));
export const root = existsSync(path.join(process.cwd(), "python", "memory_bridge.py"))
  ? process.cwd()
  : existsSync(path.join(process.cwd(), "patchrecall", "python", "memory_bridge.py"))
  ? path.join(process.cwd(), "patchrecall")
  : path.resolve(serverDir, "..");

export function getDataRoot(): string {
  return path.resolve(process.env.PATCHRECALL_DATA_DIR || path.join(root, ".patchrecall"));
}

export const dataRoot = getDataRoot();
export const CURRENT_SCHEMA_VERSION = 2;

function compatibleSettings(configured: Settings): Settings {
  const legacyGraph = configured.memoryMode === undefined && (configured.memoryPolicy !== undefined || Boolean(configured.memoryModel || configured.embeddingModel));
  return {
    ...defaults(), ...configured,
    engineRegistry: { ...defaults().engineRegistry, ...configured.engineRegistry },
    memoryMode: configured.memoryMode || (legacyGraph && configured.memoryPolicy !== "local_only" ? "hybrid" : "local"),
    graphRecall: configured.graphRecall ?? (legacyGraph && configured.memoryPolicy !== "local_only"),
    reviewMode: configured.reviewMode || (configured.memoryMode === undefined && (!configured.engineRegistry?.review || configured.engineRegistry.review === "greptile") ? "greptile" : "selected-model"),
  };
}

export function migrateStoreData(data: StoreData): StoreData {
  if ((data.schemaVersion || 0) > CURRENT_SCHEMA_VERSION) throw new Error("This data was written by a newer AutomateCLI version. Update the app before opening it.");
  const configured = data.settings;
  data.settings = compatibleSettings(configured);
  if (!data.schemaVersion) {
    for (const project of data.projects) {
      project.source ||= projectSource(project);
      // Legacy readiness combined external services with source inspection. Recheck it explicitly.
      delete project.readiness;
      delete project.capabilities;
    }
  }
  data.imports ||= [];
  for (const operation of data.imports) if (operation.status === "running") {
    operation.status = "interrupted";
    operation.error = "The app stopped during this import. Any staging directory is preserved; retry the connection.";
    operation.updatedAt = new Date().toISOString();
  }
  data.schemaVersion = CURRENT_SCHEMA_VERSION;
  return data;
}

const localExe = (engine: string, exe: string) =>
  path.join(
    root,
    ".engines",
    engine,
    process.platform === "win32" ? "Scripts" : "bin",
    exe + (process.platform === "win32" ? ".exe" : "")
  );

export function defaults(): Settings {
  const aiderPath = localExe("aider", "aider");
  const pythonPath = localExe("graphiti", "python");
  const installedCommands = path.join(root, ".engines", "commands.json");
  const overrides = existsSync(installedCommands) ? JSON.parse(readFileSync(installedCommands, "utf8")) : {};
  return {
    aider: { command: existsSync(aiderPath) ? aiderPath : "aider", args: [] },
    greptile: { command: "greptile", args: [] },
    python: { command: existsSync(pythonPath) ? pythonPath : "python", args: [] },
    model: "",
    memoryProvider: "gemini",
    memoryMode: "local",
    graphRecall: false,
    reviewMode: "selected-model",
    memoryModel: "",
    embeddingModel: "",
    rerankerModel: "",
    memoryBaseUrl: "",
    embeddingBaseUrl: "",
    maxAttempts: 3,
    timeoutSeconds: 600,
    codingBaseUrl: "",
    modelReview: { baseUrl: "http://127.0.0.1:11434/v1", model: "" },
    memoryPolicy: "required",
    learning: { enabled: true },
    engineRegistry: {
      repair: "aider",
      review: "greptile",
      memory: "graphiti",
    },
    ...overrides,
  };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    return err.code === "EPERM";
  }
}

export function validateStoreSchema(data: unknown): data is StoreData {
  if (!data || typeof data !== "object") return false;
  const candidate = data as Partial<StoreData>;
  if (!candidate.settings || typeof candidate.settings !== "object") return false;
  if (!Array.isArray(candidate.projects)) return false;
  if (!Array.isArray(candidate.runs)) return false;
  if (candidate.schemaVersion !== undefined && (!Number.isInteger(candidate.schemaVersion) || candidate.schemaVersion < 0)) return false;
  if (candidate.imports !== undefined && !Array.isArray(candidate.imports)) return false;
  return true;
}

export class Store {
  directory: string;
  data: StoreData = { settings: defaults(), projects: [], runs: [] };
  private saving?: Promise<void>;
  private dirty = false;
  private saveTimer?: NodeJS.Timeout;
  private retryCount = 0;
  private pendingEvents: { runId: string; event: Run["events"][number] }[] = [];
  private saveParticipants = new Set<Run>();
  private persistenceMeasurements = emptyStats();
  persistence: NonNullable<StoreData["persistence"]> = { status: "healthy", measurements: this.persistenceMeasurements };

  constructor(directory?: string) {
    this.directory = directory ? path.resolve(directory) : getDataRoot();
  }

  get lockFile(): string {
    return path.join(this.directory, ".store.lock");
  }

  get stateFile(): string {
    return path.join(this.directory, "state.json");
  }

  get backupsDir(): string {
    return path.join(this.directory, "backups");
  }

  async acquireLock(timeoutMs = 5000): Promise<() => Promise<void>> {
    await mkdir(this.directory, { recursive: true });
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const handle = await open(this.lockFile, "wx");
        const lockInfo = JSON.stringify({ pid: process.pid, createdAt: Date.now() });
        await handle.writeFile(lockInfo, "utf8");
        await handle.sync();
        await handle.close();
        let released = false;
        return async () => {
          if (released) return;
          released = true;
          try {
            await unlink(this.lockFile);
          } catch {
            // ignore unlink error on cleanup
          }
        };
      } catch (error: unknown) {
        const err = error as NodeJS.ErrnoException;
        if (err.code === "EEXIST") {
          try {
            const raw = await readFile(this.lockFile, "utf8");
            const parsed = JSON.parse(raw);
            const lockAge = Date.now() - (parsed.createdAt || 0);
            if (typeof parsed.pid === "number" && (!isPidAlive(parsed.pid) || lockAge > 30_000)) {
              await unlink(this.lockFile);
              continue;
            }
          } catch {
            await unlink(this.lockFile).catch(() => {});
            continue;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        } else {
          throw error;
        }
      }
    }
    throw new Error(`Timeout waiting for Store lock on ${this.lockFile}`);
  }

  async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const release = await this.acquireLock();
    try {
      if (existsSync(this.stateFile)) {
        try {
          const raw = await readFile(this.stateFile, "utf8");
          const parsed = JSON.parse(raw);
          if (validateStoreSchema(parsed)) {
            this.data = parsed;
          } else {
            await this.quarantineCorruptState("Schema validation failed");
          }
        } catch (readErr) {
          await this.quarantineCorruptState(readErr instanceof Error ? readErr.message : "JSON parse failed");
        }
      } else {
        this.data = { settings: defaults(), projects: [], runs: [] };
      }

      this.data = migrateStoreData(this.data);
      for (const run of this.data.runs) {
        if (/^[\w-]+$/.test(run.id) && !existsSync(path.join(this.directory, "runs", run.id, "events.jsonl"))) {
          for (const event of run.events || []) this.pendingEvents.push({ runId: run.id, event });
        }
        if (run.status === "running") {
          run.status = "blocked";
          run.error = "The application stopped during this run. Its worktree and evidence were preserved. Start a new run to continue.";
          interruptImplementation(run, false, run.error);
          for (const phase of run.phases) if (phase.status === "running") { phase.status = "failed"; phase.detail = run.error; }
          run.revision = (run.revision || 0) + 1;
          run.updatedAt = new Date().toISOString();
          if (run.metrics) { run.metrics.active = false; run.metrics.incomplete = true; run.metrics.outcome = "blocked"; run.metrics.updatedAt = run.updatedAt; }
        }
      }
      await this.saveInternal();
    } finally {
      await release();
    }
  }

  private async quarantineCorruptState(reason: string): Promise<void> {
    const corruptFile = path.join(this.directory, `state.corrupt-${Date.now()}.json`);
    try {
      await rename(this.stateFile, corruptFile);
    } catch {
      // ignore rename failure
    }
    const restored = await this.restoreLatestBackup();
    if (!restored) {
      this.data = { settings: defaults(), projects: [], runs: [] };
    }
  }

  async listBackups(): Promise<string[]> {
    try {
      if (!existsSync(this.backupsDir)) return [];
      const files = (await readdir(this.backupsDir)).filter((f) => f.startsWith("state-") && f.endsWith(".json"));
      files.sort().reverse();
      return files;
    } catch {
      return [];
    }
  }

  async restoreLatestBackup(): Promise<boolean> {
    try {
      if (!existsSync(this.backupsDir)) return false;
      const files = (await readdir(this.backupsDir)).filter((f) => f.startsWith("state-") && f.endsWith(".json"));
      files.sort().reverse();
      for (const file of files) {
        try {
          const content = await readFile(path.join(this.backupsDir, file), "utf8");
          const parsed = JSON.parse(content);
          if (validateStoreSchema(parsed)) {
            this.data = parsed;
            return true;
          }
        } catch {
          continue;
        }
      }
    } catch {
      // ignore backup scan failure
    }
    return false;
  }

  private async pruneBackups(maxBackups = 5): Promise<void> {
    try {
      if (!existsSync(this.backupsDir)) return;
      const files = (await readdir(this.backupsDir)).filter((f) => f.startsWith("state-") && f.endsWith(".json"));
      if (files.length <= maxBackups) return;
      files.sort();
      const toDelete = files.slice(0, files.length - maxBackups);
      for (const file of toDelete) {
        await unlink(path.join(this.backupsDir, file)).catch(() => {});
      }
    } catch {
      // ignore prune errors
    }
  }

  protected async saveInternal(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    await mkdir(this.backupsDir, { recursive: true });

    // Detailed streaming evidence is appended in batches; snapshots retain only a tail.
    const pending = this.pendingEvents.splice(0);
    const completed = new Set<Run["events"][number]>();
    try {
      const grouped = new Map<string, Run["events"]>();
      for (const item of pending) { const events = grouped.get(item.runId) || []; events.push(item.event); grouped.set(item.runId, events); }
      for (const [runId, events] of grouped) {
        if (!/^[\w-]+$/.test(runId)) throw new Error("Invalid run evidence identity.");
        const folder = path.join(this.directory, "runs", runId); await mkdir(folder, { recursive: true });
        const log = await open(path.join(folder, "events.jsonl"), "a", 0o600);
        const originalSize = (await log.stat()).size;
        try {
          await log.writeFile(events.map(event => JSON.stringify(event)).join("\n") + "\n"); await log.sync();
          for (const event of events) completed.add(event);
        } catch (error) { await log.truncate(originalSize); await log.sync(); throw error; }
        finally { await log.close(); }
      }
    } catch (error) { this.pendingEvents.unshift(...pending.filter(item => !completed.has(item.event))); throw error; }
    const snapshot = JSON.stringify({ ...this.data, persistence: this.persistence, runs: this.data.runs.map(run => ({ ...run, events: run.events?.slice(-120) })) });
    const temp = path.join(this.directory, `state-${process.pid}-${Date.now()}.tmp`);
    const handle = await open(temp, "w", 0o600);
    try {
      await handle.writeFile(snapshot, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, this.stateFile);
    await chmod(this.stateFile, 0o600).catch(() => {});

    // Save a copy to backups
    try {
      const backupFile = path.join(this.backupsDir, `state-${Date.now()}.json`);
      await copyFile(this.stateFile, backupFile);
      await this.pruneBackups(5);
    } catch {
      // ignore backup copy failure
    }
  }

  queueEvent(run: Run, event: Run["events"][number]) {
    this.pendingEvents.push({ runId: run.id, event });
    this.scheduleSave();
  }

  scheduleSave(delayMs = 200) {
    this.dirty = true;
    if (this.saveTimer || this.saving) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.save().catch(() => {
        if (this.retryCount++ < 3) this.scheduleSave(Math.min(5000, 500 * 2 ** this.retryCount));
      });
    }, delayMs);
    this.saveTimer.unref();
  }

  /** All callers share one drain, rather than queueing a full snapshot per chunk. */
  save(participant?: Run): Promise<void> {
    if (participant?.metrics) this.saveParticipants.add(participant);
    this.dirty = true;
    this.data.revision = (this.data.revision || 0) + 1;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined; }
    if (this.saving) return this.saving;
    this.saving = (async () => {
      while (this.dirty) {
        this.dirty = false;
        const participants = new Set([...this.saveParticipants, ...this.data.runs.filter(run => run.metrics?.active)]);
        this.saveParticipants.clear();
        const finish = [...participants].map(run => beginTiming(run, "persistence")), start = performance.now();
        let succeeded = false;
        try {
          const release = await this.acquireLock();
          try { await this.saveInternal(); succeeded = true; } finally { await release(); }
        } finally {
          const status = succeeded ? "ok" : "failed";
          addTiming(this.persistenceMeasurements, performance.now() - start, status);
          for (const stop of finish) stop(status);
        }
      }
      this.persistence = { status: "healthy", lastSavedAt: new Date().toISOString(), measurements: this.persistenceMeasurements };
      this.retryCount = 0;
    })().catch(error => {
      this.dirty = true;
      this.persistence = { ...this.persistence, status: "error", error: redact((error as Error).message).slice(0, 1000) };
      console.error("State persistence failed:", this.persistence.error);
      throw error;
    }).finally(() => { this.saving = undefined; });
    return this.saving;
  }
}
