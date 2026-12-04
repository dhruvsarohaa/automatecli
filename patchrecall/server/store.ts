import "./env";
import { mkdir, readFile, chmod, unlink, open, readdir, copyFile, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { Settings, StoreData } from "./types";
import type { Run } from "./types";
import { interruptImplementation } from "./implementation-plan";
import { redact } from "./process";
import { addTiming, beginTiming, emptyStats } from "./run-metrics";
import { projectSource } from "./project-capabilities";
import { storeSchemaIssues, validateStoreSchema } from "./store-schema";
import { claimFileLock, claimStoreOwner, renameWithRetry } from "./store-lock";
export { validateStoreSchema } from "./store-schema";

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
export const CURRENT_SCHEMA_VERSION = 3;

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

export function migrateStoreData(data: StoreData, options: { recoverInterrupted?: boolean } = {}): StoreData {
  if ((data.schemaVersion || 0) > CURRENT_SCHEMA_VERSION) throw new Error("This data was written by a newer AutomateCLI version. Update the app before opening it.");
  const issues = storeSchemaIssues(data);
  if (issues.length) throw Error(`Saved state is invalid: ${issues.join("; ")}`);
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
  for (const operation of data.imports) if (options.recoverInterrupted !== false && operation.status === "running") {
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

const digest = (raw: string) => createHash("sha256").update(raw).digest("hex");
const backupTime = (file: string) => Number(/^state-(\d+)/.exec(file)?.[1] || 0);
const newestBackupsFirst = (left: string, right: string) => backupTime(right) - backupTime(left) || right.localeCompare(left);
/**
 * Which backups to keep out of `files`. Every save writes one, and a run saves several times a second, so "the newest five" would all
 * be seconds old and a bad write noticed a minute later would have replaced every copy. The newest few are kept for interrupted writes,
 * plus the newest backup at least 10 minutes old and the newest at least an hour old for damage that is noticed late.
 */
export function retainedBackups(files: string[], now = Date.now(), max = 5): Set<string> {
  const ordered = [...files].sort(newestBackupsFirst), keep = new Set(ordered.slice(0, Math.max(1, max - 2)));
  for (const minutes of [10, 60]) {
    const older = ordered.find(file => now - backupTime(file) >= minutes * 60_000);
    if (older) keep.add(older);
  }
  for (const file of ordered) { if (keep.size >= max) break; keep.add(file); }
  return keep;
}
const STALE_TEMPORARY_MS = 5 * 60_000;
export class StoreRecoveryError extends Error {
  constructor(message: string, public readonly stateFile: string) { super(message); this.name = "StoreRecoveryError"; }
}
function assertCompatible(value: unknown) {
  if (value && typeof value === "object") {
    const version = (value as { schemaVersion?: unknown }).schemaVersion;
    if (typeof version === "number" && version > CURRENT_SCHEMA_VERSION) throw Error("This data was written by a newer AutomateCLI version. Update the app before opening it. The state and backups were left unchanged.");
    if (version !== undefined && (typeof version !== "number" || !Number.isInteger(version) || version < 0)) throw Error("This data uses an unknown AutomateCLI schema version. The state and backups were left unchanged; use a compatible app to recover it.");
    const runs = (value as { runs?: unknown }).runs;
    if (Array.isArray(runs) && runs.some(run => run?.metrics?.version > 1)) throw Error("This data contains a newer AutomateCLI metrics version. Update the app before opening it. The state and backups were left unchanged.");
    const commandGroups: unknown[] = [];
    const collectSettings = (settings: any) => {
      if (!settings || typeof settings !== "object") return;
      commandGroups.push(settings.aider, settings.greptile, settings.python, settings.codingConnection?.executable, ...Object.values(settings.accountExecutables || {}));
    };
    collectSettings((value as StoreData).settings);
    const projects = (value as StoreData).projects;
    if (Array.isArray(projects)) for (const project of projects) {
      if (Array.isArray(project?.setup)) commandGroups.push(...project.setup);
      if (Array.isArray(project?.checks)) commandGroups.push(...project.checks);
    }
    if (Array.isArray(runs)) for (const run of runs) {
      collectSettings(run?.settings);
      if (Array.isArray(run?.validationSetup)) commandGroups.push(...run.validationSetup);
      if (Array.isArray(run?.baseline?.plan)) commandGroups.push(...run.baseline.plan);
      for (const checks of [run?.checks, run?.baseline?.checks]) if (Array.isArray(checks)) commandGroups.push(...checks.map(check => check?.command));
    }
    if (commandGroups.some(command => {
      const capability = (command as any)?.runnerCapability;
      return capability && typeof capability === "object" && (capability.id !== "npm-advisory-check" || capability.version !== 1);
    })) throw Error("This data uses an unknown AutomateCLI runner capability or version. The state and backups were left unchanged; use a compatible app to recover it.");
  }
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
  private ownerRelease?: () => Promise<void>;
  private expectedStateDigest?: string;
  private loaded = false;
  private closed = false;
  private readonly readOnly: boolean;
  recovery?: { restoredFrom: string; preservedState?: string; reason: string };
  persistence: NonNullable<StoreData["persistence"]> = { status: "healthy", measurements: this.persistenceMeasurements };

  constructor(directory?: string, options: { readOnly?: boolean } = {}) {
    this.directory = directory ? path.resolve(directory) : getDataRoot();
    this.readOnly = options.readOnly === true;
  }

  /** Adapter preflight: refuse a write before it can mutate the live local records. */
  assertWritable(): void {
    if (this.closed || this.readOnly) throw Error("This Store cannot write after closing or in read-only mode.");
    if (!this.loaded || !this.ownerRelease) throw Error("Load the Store before writing so writer ownership is established.");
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
    return claimFileLock(this.lockFile, timeoutMs);
  }

  async load(): Promise<void> {
    if (this.closed) throw Error("This Store has been closed.");
    this.recovery = undefined;
    if (!this.readOnly && !this.ownerRelease) this.ownerRelease = await claimStoreOwner(this.directory, this);
    let release = async () => {};
    try {
      if (!this.readOnly) { release = await this.acquireLock(); await this.removeStaleTemporaries(); }
      if (existsSync(this.stateFile)) {
        const raw = await readFile(this.stateFile, "utf8");
        this.expectedStateDigest = digest(raw);
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch (error) {
          if (this.readOnly) throw new StoreRecoveryError(`Saved state is not valid JSON. Open the app to restore a backup. ${this.stateFile}`, this.stateFile);
          await this.quarantineCorruptState(error instanceof Error ? error.message : "JSON parse failed");
        }
        if (parsed !== undefined) {
          assertCompatible(parsed);
          const issues = storeSchemaIssues(parsed);
          if (!issues.length) this.data = parsed as StoreData;
          else {
            if (this.readOnly) throw new StoreRecoveryError(`Saved state needs recovery: ${issues.join("; ")}`, this.stateFile);
            await this.quarantineCorruptState(issues.join("; "));
          }
        }
      } else {
        if ((await this.listBackups()).length) {
          if (this.readOnly || !await this.restoreLatestBackup()) throw new StoreRecoveryError(`The primary state is missing and needs backup recovery: ${this.stateFile}`, this.stateFile);
          this.recovery = { restoredFrom: this.recovery!.restoredFrom, reason: "Primary state is missing; restored an interrupted write from backup." };
        } else {
          this.data = { settings: defaults(), projects: [], runs: [] };
        }
        this.expectedStateDigest = undefined;
      }
      if (!this.readOnly && (this.data.schemaVersion || 0) < CURRENT_SCHEMA_VERSION && existsSync(this.stateFile)) await this.preserveMigrationSource();
      this.data = migrateStoreData(this.data, { recoverInterrupted: !this.readOnly });
      if (this.readOnly) { this.loaded = true; return; }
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
      this.loaded = true;
    } catch (error) {
      this.persistence = { ...this.persistence, status: "error", error: redact(error instanceof Error ? error.message : String(error)).slice(0, 1000) };
      if (!this.loaded) { await this.ownerRelease?.(); this.ownerRelease = undefined; }
      throw error;
    } finally {
      await release();
    }
  }

  /**
   * A crash between writing a snapshot and renaming it leaves a full copy of the state under a temporary name. They are never read
   * again, so each one is dead weight that grows with every unclean exit. Only files this store's own naming produced and that are
   * clearly older than any save in progress are removed.
   */
  private async removeStaleTemporaries(): Promise<void> {
    const candidates = [
      ...(await readdir(this.directory).catch(() => [] as string[])).filter(file => /^state-\d+-\d+-[0-9a-f-]{36}\.tmp$/.test(file)).map(file => path.join(this.directory, file)),
      ...(await readdir(this.backupsDir).catch(() => [] as string[])).filter(file => /^state-\d+-[0-9a-f-]{36}\.json\.tmp$/.test(file)).map(file => path.join(this.backupsDir, file)),
    ];
    for (const file of candidates) {
      try { if (Date.now() - (await stat(file)).mtimeMs > STALE_TEMPORARY_MS) await unlink(file); } catch { /* Already gone, or still held: the next start tries again. */ }
    }
  }

  private async quarantineCorruptState(reason: string): Promise<void> {
    // Find a valid compatible backup first. If none exists, preserve the exact
    // primary file in place and report an error instead of writing empty history.
    const restored = await this.restoreLatestBackup();
    if (!restored) throw new StoreRecoveryError(`Saved state cannot be opened (${reason}). No valid backup is available. The original file was preserved at ${this.stateFile}; restore a known-good backup before retrying.`, this.stateFile);
    const corruptFile = path.join(this.directory, `state.corrupt-${Date.now()}-${randomUUID()}.json`);
    await copyFile(this.stateFile, corruptFile);
    await chmod(corruptFile, 0o600);
    const handle = await open(corruptFile, "r+"); try { await handle.sync(); } finally { await handle.close(); }
    this.recovery = { restoredFrom: this.recovery!.restoredFrom, preservedState: corruptFile, reason };
  }

  protected async preserveMigrationSource(): Promise<void> {
    const folder = path.join(this.directory, "migrations");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const file = path.join(folder, `state-v${this.data.schemaVersion || 0}-${Date.now()}-${randomUUID()}.json`);
    await copyFile(this.recovery?.restoredFrom || this.stateFile, file);
    await chmod(file, 0o600);
    const handle = await open(file, "r+"); try { await handle.sync(); } finally { await handle.close(); }
  }

  async listBackups(): Promise<string[]> {
    try {
      if (!existsSync(this.backupsDir)) return [];
      const files = (await readdir(this.backupsDir)).filter((f) => f.startsWith("state-") && f.endsWith(".json"));
      files.sort(newestBackupsFirst);
      return files;
    } catch (error) { throw new StoreRecoveryError(`Backups could not be listed: ${error instanceof Error ? error.message : String(error)}`, this.stateFile); }
  }

  async restoreLatestBackup(): Promise<boolean> {
    if (this.readOnly) throw Error("A read-only Store cannot restore backups.");
    try {
      if (!existsSync(this.backupsDir)) return false;
      const files = (await readdir(this.backupsDir)).filter((f) => f.startsWith("state-") && f.endsWith(".json"));
      files.sort(newestBackupsFirst);
      for (const file of files) {
        try {
          const content = await readFile(path.join(this.backupsDir, file), "utf8");
          const parsed = JSON.parse(content);
          assertCompatible(parsed);
          if (validateStoreSchema(parsed)) {
            this.data = parsed;
            this.recovery = { restoredFrom: path.join(this.backupsDir, file), reason: "Restored the latest valid backup." };
            return true;
          }
        } catch (error) {
          if (error instanceof Error && /newer AutomateCLI|unknown AutomateCLI/.test(error.message)) throw error;
          continue;
        }
      }
    } catch (error) { throw new StoreRecoveryError(`Backup recovery failed: ${error instanceof Error ? error.message : String(error)}`, this.stateFile); }
    return false;
  }

  private async pruneBackups(maxBackups = 5): Promise<void> {
    try {
      if (!existsSync(this.backupsDir)) return;
      const files = (await readdir(this.backupsDir)).filter((f) => f.startsWith("state-") && f.endsWith(".json"));
      if (files.length <= maxBackups) return;
      const keep = retainedBackups(files, Date.now(), maxBackups);
      for (const file of files) if (!keep.has(file)) await unlink(path.join(this.backupsDir, file));
    } catch (error) { throw new StoreRecoveryError(`Backup retention failed: ${error instanceof Error ? error.message : String(error)}`, this.stateFile); }
  }

  protected async saveInternal(): Promise<void> {
    if (this.readOnly) throw Error("This Store is read-only; saving is disabled.");
    if (this.closed) throw Error("This Store has been closed.");
    const currentRaw = await readFile(this.stateFile, "utf8").catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
    if ((currentRaw === undefined ? undefined : digest(currentRaw)) !== this.expectedStateDigest) throw Error("Saved state changed since this Store loaded it. Reload before saving; this stale writer cannot overwrite newer history.");
    const issues = storeSchemaIssues(this.data);
    if (issues.length) throw Error(`State cannot be saved: ${issues.join("; ")}`);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await mkdir(this.backupsDir, { recursive: true, mode: 0o700 });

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
    const temp = path.join(this.directory, `state-${process.pid}-${Date.now()}-${randomUUID()}.tmp`);
    const handle = await open(temp, "w", 0o600);
    try {
      await handle.writeFile(snapshot, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    // A synced, atomically named backup exists before replacing primary state.
    // Backup failure stops the write and is visible through persistence status.
    try { await this.writeBackup(snapshot); await renameWithRetry(temp, this.stateFile); }
    catch (error) { await unlink(temp).catch(() => {}); throw error; }
    this.expectedStateDigest = digest(snapshot);
    await chmod(this.stateFile, 0o600).catch(() => {});

    await this.pruneBackups(5);
  }

  protected async writeBackup(snapshot: string): Promise<void> {
    const previous = (await readdir(this.backupsDir)).map(file => /^state-(\d+)(?:-|\.json$)/.exec(file)?.[1]).filter(Boolean).map(Number).filter(Number.isSafeInteger);
    const timestamp = previous.reduce((latest, value) => Math.max(latest, value + 1), Date.now());
    const file = path.join(this.backupsDir, `state-${timestamp}-${randomUUID()}.json`), temp = `${file}.tmp`;
    const handle = await open(temp, "wx", 0o600);
    try { await handle.writeFile(snapshot, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    try { await renameWithRetry(temp, file); }
    catch (error) { await unlink(temp).catch(() => {}); throw error; }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    try {
      // A save that was already failing (a locked file, a full disk that has since cleared) still gets one more attempt before the
      // process lets go of the data directory; only that final attempt's failure is reported.
      if (this.saving) await this.saving.catch(() => {});
      if (this.dirty && !this.readOnly) await this.save();
    }
    finally {
      if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined; }
      this.closed = true; await this.ownerRelease?.(); this.ownerRelease = undefined;
    }
  }

  queueEvent(run: Run, event: Run["events"][number]) {
    this.pendingEvents.push({ runId: run.id, event });
    this.scheduleSave();
  }

  scheduleSave(delayMs = 200) {
    if (this.closed || this.readOnly) throw Error("This Store cannot schedule writes after closing or in read-only mode.");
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
    if (this.closed || this.readOnly) return Promise.reject(Error("This Store cannot save after closing or in read-only mode."));
    if (!this.ownerRelease) return Promise.reject(Error("Load the Store before saving so writer ownership is established."));
    if (participant?.metrics) this.saveParticipants.add(participant);
    this.dirty = true;
    this.data.revision = (this.data.revision || 0) + 1;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined; }
    if (this.saving) return this.saving;
    this.saving = (async () => {
      while (this.dirty) {
        this.dirty = false;
        const issues = storeSchemaIssues(this.data);
        if (issues.length) throw Error(`State cannot be saved: ${issues.join("; ")}`);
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
