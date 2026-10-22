import { mkdir, readFile, writeFile, rename, chmod } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Settings, StoreData } from "./types";

export const root = process.cwd();
export const dataRoot = path.resolve(process.env.PATCHRECALL_DATA_DIR || path.join(root, ".patchrecall"));
const localExe = (engine: string, exe: string) => path.join(root, ".engines", engine, process.platform === "win32" ? "Scripts" : "bin", exe + (process.platform === "win32" ? ".exe" : ""));
export function defaults(): Settings {
  const aiderPath = localExe("aider", "aider");
  const pythonPath = localExe("graphiti", "python");
  const installedCommands = path.join(root, ".engines", "commands.json");
  const overrides = existsSync(installedCommands) ? JSON.parse(readFileSync(installedCommands, "utf8")) : {};
  return {
    aider: { command: existsSync(aiderPath) ? aiderPath : "aider", args: [] },
    greptile: { command: "greptile", args: [] },
    python: { command: existsSync(pythonPath) ? pythonPath : "python", args: [] },
    model: "", memoryProvider: "gemini", memoryModel: "", embeddingModel: "", rerankerModel: "",
    memoryBaseUrl: "", embeddingBaseUrl: "", maxAttempts: 3, timeoutSeconds: 600,
    ...overrides,
  };
}
export class Store {
  data: StoreData = { settings: defaults(), projects: [], runs: [] };
  private tail: Promise<unknown> = Promise.resolve();
  constructor(public directory = dataRoot) {}
  async load() {
    await mkdir(this.directory, { recursive: true });
    try { this.data = JSON.parse(await readFile(path.join(this.directory, "state.json"), "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    for (const run of this.data.runs) {
      if (run.status === "running") { run.status = "blocked"; run.error = "The application stopped during this run. Its worktree and evidence were preserved. Start a new run to continue."; }
    }
    await this.save();
  }
  save() {
    const snapshot = JSON.stringify(this.data, null, 2);
    this.tail = this.tail.catch(() => {}).then(async () => {
      const temp = path.join(this.directory, "state.tmp");
      await writeFile(temp, snapshot, { mode: 0o600 });
      await rename(temp, path.join(this.directory, "state.json"));
      await chmod(path.join(this.directory, "state.json"), 0o600).catch(() => {});
    });
    return this.tail;
  }
}
