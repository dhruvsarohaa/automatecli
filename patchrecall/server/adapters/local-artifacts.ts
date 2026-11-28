import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ArtifactStore } from "../ports";

const inside = (root: string, file: string) => { const relative = path.relative(root, file); return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`); };
export class LocalArtifactStore implements ArtifactStore {
  private directory: string;
  constructor(directory: string) { this.directory = path.resolve(directory); }
  root(runId: string) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(runId) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(runId)) throw Error("Invalid artifact run identity.");
    return path.join(this.directory, "runs", runId);
  }
  resolve(runId: string, relative: string) {
    if (typeof relative !== "string" || !relative || path.isAbsolute(relative) || path.win32.isAbsolute(relative) || /[\x00-\x1f:]/.test(relative)) throw Error("Artifact names must be relative paths within their run.");
    const segments = relative.replaceAll("\\", "/").split("/");
    if (segments.some(segment => !segment || segment === "." || segment === ".." || /[. ]$/.test(segment) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(segment))) throw Error("Artifact path traversal or reserved names are forbidden.");
    const file = path.resolve(this.root(runId), ...segments);
    if (!inside(this.root(runId), file)) throw Error("Artifact path escaped its run.");
    return file;
  }
  private async parents(file: string, create: boolean) {
    const root = await lstat(this.directory);
    if (!root.isDirectory() || root.isSymbolicLink()) throw Error("Artifact storage root must be a real directory.");
    const canonical = await realpath(this.directory);
    let current = this.directory;
    for (const segment of path.relative(this.directory, path.dirname(file)).split(path.sep)) {
      current = path.join(current, segment);
      if (create) { try { await mkdir(current); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; } }
      const info = await lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink() || !inside(canonical, await realpath(current))) throw Error("Artifact directories cannot be symlinks or escape storage.");
    }
    return canonical;
  }
  async read(runId: string, relative: string): Promise<Uint8Array> {
    const file = this.resolve(runId, relative), canonical = await this.parents(file, false), info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw Error("Artifact reads require a regular file without symlinks.");
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      if (!(await handle.stat()).isFile() || !inside(canonical, await realpath(file))) throw Error("Artifact file escaped storage.");
      return await handle.readFile();
    } finally { await handle.close(); }
  }
  async write(runId: string, relative: string, content: string | Uint8Array): Promise<void> {
    const file = this.resolve(runId, relative); await this.parents(file, true);
    try { const info = await lstat(file); if (!info.isFile() || info.isSymbolicLink()) throw Error("Artifact writes cannot replace symlinks or non-files."); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const temporary = `${file}.${randomUUID()}.tmp`, handle = await open(temporary, "wx", 0o600);
    let committed = false;
    try {
      try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
      await this.parents(file, false); await rename(temporary, file); committed = true;
    } finally { if (!committed) await unlink(temporary).catch(() => {}); }
  }
}
