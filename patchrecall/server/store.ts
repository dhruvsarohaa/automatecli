import "./env";
import { mkdir, readFile, writeFile, rename, chmod, unlink, open, readdir, copyFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Settings, StoreData } from "./types";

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
    memoryModel: "",
    embeddingModel: "",
    rerankerModel: "",
    memoryBaseUrl: "",
    embeddingBaseUrl: "",
    maxAttempts: 3,
    timeoutSeconds: 600,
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
  return true;
}

export class Store {
  directory: string;
  data: StoreData = { settings: defaults(), projects: [], runs: [] };
  private tail: Promise<unknown> = Promise.resolve();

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

      for (const run of this.data.runs) {
        if (run.status === "running") {
          run.status = "blocked";
          run.error = "The application stopped during this run. Its worktree and evidence were preserved. Start a new run to continue.";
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

  private async saveInternal(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    await mkdir(this.backupsDir, { recursive: true });

    const snapshot = JSON.stringify(this.data, null, 2);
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

  save(): Promise<unknown> {
    this.tail = this.tail.catch(() => {}).then(async () => {
      const release = await this.acquireLock();
      try {
        await this.saveInternal();
      } finally {
        await release();
      }
    });
    return this.tail;
  }
}
