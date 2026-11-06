import { constants } from "node:fs";
import { lstat, realpath, opendir, mkdir, open, writeFile, readFile, rename, rm, link, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { gitEnvironment } from "./env";
import { detectToolchain, filesystemIdentity } from "./projects";
import { inspectReadiness } from "./readiness";
import type { Store } from "./store";
import type { FolderApplyResult, FolderFile, FolderInspection, FolderManifest, Project, Run } from "./types";

const exec = promisify(execFile);
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
export const FOLDER_LIMITS = { files: 5000, entries: 20000, fileBytes: 2 * 1024 * 1024, totalBytes: 50 * 1024 * 1024, depth: 24 };
const generated = new Set([".git", ".hg", ".svn", "node_modules", ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".next", ".nuxt", "dist", "build", "target", "coverage", ".cache", ".engines", ".patchrecall"]);

export function folderExclusion(relative: string): string | undefined {
  const pieces = relative.split("/");
  if (pieces.some(piece => generated.has(piece.toLowerCase()) || piece.toLowerCase().startsWith(".automatecli-"))) return "Generated, dependency, version-control, or application data";
  const name = pieces.at(-1)!.toLowerCase();
  if (/^\.env(?:\.|$)|^(?:\.npmrc|\.pypirc|\.netrc|credentials(?:\..*)?|secrets?(?:\..*)?|id_rsa|id_ed25519)$|\.(?:pem|key|p12|pfx|keystore)$/.test(name) || pieces.some(piece => [".ssh", ".aws", ".azure", ".gnupg"].includes(piece.toLowerCase()))) return "Credential filename rule";
  return undefined;
}
function hasSecret(bytes: Buffer) {
  return /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\bsk-[a-zA-Z0-9_-]{16,}|\bAIza[\w-]{20,}|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})|(?:api[_-]?key|password|secret|access[_-]?token)\s*[=:]\s*["'][^"'\r\n]{8,}["']/i.test(bytes.toString("utf8"));
}
function relativePath(value: string): string {
  if (!value || value.includes("\\") || value.includes(":" ) || /[\x00-\x1f\x7f]/.test(value) || value.startsWith("/") || value.split("/").some(piece => !piece || piece === "." || piece === ".." || /[. ]$/.test(piece) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(piece))) throw new Error(`Unsupported file path: ${value}`);
  return value;
}
function within(root: string, target: string) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}
async function safeRoot(input: string): Promise<string> {
  if (!path.isAbsolute(input)) throw new Error("Enter an absolute folder path on the machine running AutomateCLI.");
  const resolved = path.resolve(input);
  // Refuse symlinks and Windows junctions, including in the selected root's ancestors.
  let current = path.parse(resolved).root;
  for (const piece of path.relative(current, resolved).split(path.sep).filter(Boolean)) {
    current = path.join(current, piece);
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Choose a real directory without symlinks or junctions in its path.");
  }
  return realpath(resolved);
}
async function safeParents(root: string, relative: string, create = false) {
  relativePath(relative);
  let current = root;
  for (const part of relative.split("/").slice(0, -1)) {
    current = path.join(current, part);
    if (create) await mkdir(current).catch(error => { if (error.code !== "EEXIST") throw error; });
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink() || !within(root, await realpath(current))) throw new Error("A parent directory is a link or is no longer inside the selected root.");
  }
}
async function bytesAt(root: string, relative: string): Promise<{ bytes: Buffer; mode: number }> {
  await safeParents(root, relative);
  const target = path.join(root, relative);
  const before = await lstat(target);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > FOLDER_LIMITS.fileBytes) throw new Error("Only bounded regular files with one hard link can be imported or replaced.");
  const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const actual = await file.stat();
    if (actual.ino !== before.ino || actual.dev !== before.dev || !actual.isFile()) throw new Error("The file changed while being opened. Inspect again.");
    const buffer = Buffer.alloc(FOLDER_LIMITS.fileBytes + 1);
    let length = 0;
    while (length < buffer.length) { const read = await file.read(buffer, length, buffer.length - length, null); if (!read.bytesRead) break; length += read.bytesRead; }
    const bytes = buffer.subarray(0, length);
    const after = await file.stat();
    const current = await lstat(target);
    if (bytes.length > FOLDER_LIMITS.fileBytes || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || current.ino !== before.ino || current.dev !== before.dev || current.isSymbolicLink()) throw new Error("The file changed while being read. Inspect again.");
    return { bytes, mode: before.mode & 0o777 };
  } finally { await file.close(); }
}
async function rawGit(cwd: string, args: string[], signal?: AbortSignal) {
  const result = await exec("git", ["--literal-pathspecs", "-c", "core.quotePath=false", ...args], { cwd, signal, windowsHide: true, timeout: 30000, maxBuffer: 65 * 1024 * 1024, encoding: "buffer", env: { ...gitEnvironment(), NODE_ENV: process.env.NODE_ENV || "development", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } });
  return result.stdout;
}
const fingerprint = (files: FolderFile[], excluded: FolderInspection["excluded"]) => digest(JSON.stringify({ files, excluded }));

export class FolderImports {
  private previews = new Map<string, FolderInspection>();
  private locked = false;
  private stopping = false;
  private importing?: AbortController;
  private idle?: Promise<void>;
  private release?: () => void;
  constructor(private store: Store) {}
  busy() { return this.locked; }
  async shutdown() { this.stopping = true; this.importing?.abort(); await this.idle; }
  private acquire() {
    if (this.stopping) throw new Error("Application is shutting down. No new folder operations can start.");
    if (this.locked) throw new Error("A folder import or apply is already running.");
    this.locked = true; this.idle = new Promise(resolve => { this.release = resolve; });
  }
  private unlock() { this.locked = false; this.importing = undefined; this.release?.(); this.release = undefined; }
  async inspect(input: string, signal?: AbortSignal): Promise<FolderInspection> {
    const root = await safeRoot(input);
    // Compare real paths on both sides: Windows can name one folder two ways (C:\Users\RUNNER~1 and C:\Users\runneradmin),
    // and a project inside the data directory must be refused whichever form either path arrived in.
    const managed = await realpath(path.resolve(this.store.directory)).catch(() => path.resolve(this.store.directory));
    if (within(root, managed) || within(managed, root)) throw new Error("Choose a project outside AutomateCLI's data directory, not a parent containing it.");
    const files: FolderFile[] = []; const excluded: FolderInspection["excluded"] = []; const blockers: string[] = [];
    let entries = 0, totalBytes = 0, exhausted = false;
    const walk = async (folder: string, prefix: string, depth: number) => {
      signal?.throwIfAborted();
      if (depth > FOLDER_LIMITS.depth) { blockers.push(`Depth limit reached at ${prefix}. Choose a narrower root.`); return; }
      let names: string[];
      try {
        const info = await lstat(folder);
        if (!info.isDirectory() || info.isSymbolicLink() || !within(root, await realpath(folder))) throw new Error("Directory moved or became a link.");
        names = [];
        // Stream enumeration so even a huge single directory cannot allocate an unbounded name list.
        for await (const entry of await opendir(folder)) {
          signal?.throwIfAborted();
          if (++entries > FOLDER_LIMITS.entries) { blockers.push("Entry limit reached. Choose a narrower project root."); exhausted = true; return; }
          names.push(entry.name);
        }
        names.sort();
      } catch { blockers.push(`Cannot safely read directory: ${prefix || "."}`); return; }
      for (const name of names) {
        signal?.throwIfAborted();
        if (exhausted) return;
        const relative = prefix ? `${prefix}/${name}` : name;
        try { relativePath(relative); } catch { blockers.push(`Unsupported path: ${relative}`); continue; }
        const rule = folderExclusion(relative);
        if (rule) { excluded.push({ path: relative, reason: rule }); continue; }
        try {
          const info = await lstat(path.join(root, relative));
          if (info.isSymbolicLink()) { excluded.push({ path: relative, reason: "Symlink or junction; never followed" }); continue; }
          if (info.isDirectory()) {
            if (await lstat(path.join(root, relative, ".git")).then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })) { excluded.push({ path: relative, reason: "Nested repository; select it as a separate project" }); continue; }
            await walk(path.join(root, relative), relative, depth + 1); continue;
          }
          if (!info.isFile() || info.nlink !== 1) { excluded.push({ path: relative, reason: "Special file or hard link; not copied" }); continue; }
          if (info.size > FOLDER_LIMITS.fileBytes) { blockers.push(`File exceeds 2 MiB: ${relative}. Choose a narrower root or move it out before importing.`); continue; }
          if (files.length >= FOLDER_LIMITS.files || totalBytes + info.size > FOLDER_LIMITS.totalBytes) { blockers.push("File count or 50 MiB total limit reached. Choose a narrower root."); exhausted = true; return; }
          const item = await bytesAt(root, relative);
          if (hasSecret(item.bytes)) { excluded.push({ path: relative, reason: "Possible credential content; not copied" }); continue; }
          files.push({ path: relative, bytes: item.bytes.length, sha256: digest(item.bytes), mode: item.mode }); totalBytes += item.bytes.length;
        } catch (error) { blockers.push(`Cannot safely read ${relative}: ${(error as Error).message}`); }
      }
    };
    await walk(root, "", 0);
    const configuration = await detectToolchain(root, files.map(file => file.path), async file => {
      const item = files.find(item => item.path === file);
      if (!item) throw new Error("The requested configuration file was excluded.");
      const { bytes } = await bytesAt(root, file);
      if (digest(bytes) !== item.sha256) throw new Error("Configuration changed. Inspect again.");
      return bytes.toString("utf8");
    }).catch(error => { blockers.push(`Configuration could not be inspected: ${(error as Error).message}`); return { language: "Mixed", setup: [], checks: [] }; });
    if (!files.length) blockers.push("No importable files were found. Add source files or choose another root.");
    const existing = this.store.data.projects.find(project => project.folder?.rootIdentity === filesystemIdentity(root));
    const inspection: FolderInspection = { id: randomUUID(), root, fingerprint: fingerprint(files, excluded), inspectedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 10 * 60000).toISOString(), files, excluded, blockers, totalBytes, configuration, existingProjectId: existing?.id, existingProjectName: existing?.name, existingSnapshotId: existing?.folder?.snapshotId };
    // An inspection token is process-local and short lived; it is never import authority after restart.
    for (const [id, item] of this.previews) if (Date.parse(item.expiresAt) <= Date.now()) this.previews.delete(id);
    if (this.previews.size >= 10) this.previews.delete(this.previews.keys().next().value!);
    this.previews.set(inspection.id, inspection);
    return inspection;
  }

  async create(input: { inspectionId: string; fingerprint: string; exclude?: string[]; projectId?: string; expectedSnapshotId?: string }, signal?: AbortSignal): Promise<Project> {
    this.acquire();
    this.importing = new AbortController();
    signal = signal ? AbortSignal.any([signal, this.importing.signal]) : this.importing.signal;
    let allocated: string | undefined;
    try {
      const preview = this.previews.get(input.inspectionId);
      if (!preview || Date.parse(preview.expiresAt) < Date.now()) throw new Error("Folder inspection expired. Inspect the folder again.");
      if (preview.blockers.length || input.fingerprint !== preview.fingerprint) throw new Error("Inspection has blockers or a mismatched fingerprint. Inspect again.");
      const latest = await this.inspect(preview.root, signal);
      if (latest.blockers.length || latest.fingerprint !== preview.fingerprint) throw new Error("Source changed after inspection. Inspect again before creating a copy.");
      const existing = latest.existingProjectId ? this.store.data.projects.find(project => project.id === latest.existingProjectId) : undefined;
      if (existing ? input.projectId !== existing.id || input.expectedSnapshotId !== existing.folder!.snapshotId : !!input.projectId) throw new Error("Confirm the matching existing project and current snapshot before reimporting. Unrelated folders cannot share project memory.");
      const excludedByUser = new Set(input.exclude || []);
      for (const file of excludedByUser) if (!preview.files.some(item => item.path === file)) throw new Error("Only previewed files can be deselected.");
      const files = preview.files.filter(file => !excludedByUser.has(file.path));
      if (!files.length) throw new Error("Select at least one source file.");
      const id = randomUUID();
      const parent = path.resolve(this.store.directory, "folder-snapshots");
      await mkdir(parent, { recursive: true });
      const container = path.join(parent, id); allocated = container;
      await mkdir(container);
      const destination = path.join(container, "source"); await mkdir(destination);
      for (const file of files) {
        signal?.throwIfAborted();
        const item = await bytesAt(preview.root, file.path);
        if (digest(item.bytes) !== file.sha256 || item.mode !== file.mode) throw new Error("Source changed while copying. Inspect again.");
        await mkdir(path.dirname(path.join(destination, file.path)), { recursive: true });
        await writeFile(path.join(destination, file.path), item.bytes, { flag: "wx", mode: file.mode });
      }
      const after = await this.inspect(preview.root, signal);
      if (after.blockers.length || after.fingerprint !== preview.fingerprint) throw new Error("Source changed while copying. Inspect again.");
      await rawGit(destination, ["init", "-b", "main"], signal);
      // Disable hooks, global attributes, filters, ignore rules and CRLF rewriting for byte-faithful snapshots.
      for (const [key, value] of [["core.autocrlf", "false"], ["core.hooksPath", path.join(container, "no-hooks")], ["core.attributesFile", process.platform === "win32" ? "NUL" : "/dev/null"]]) await rawGit(destination, ["config", key, value], signal);
      // .gitattributes can define filters; copied source remains present but the import uses an overriding info file.
      await writeFile(path.join(destination, ".git", "info", "attributes"), "* -filter -ident -text -eol -working-tree-encoding\n");
      await rawGit(destination, ["add", "--force", "--all", "--", "."], signal);
      await rawGit(destination, ["-c", "user.name=AutomateCLI", "-c", "user.email=automatecli@localhost", "commit", "-m", "Imported on-disk folder snapshot"], signal);
      const revision = (await rawGit(destination, ["rev-parse", "HEAD"], signal)).toString().trim();
      const configuration = await detectToolchain(destination, files.map(file => file.path));
      const createdAt = new Date().toISOString(); const projectId = existing?.id || randomUUID();
      const manifest: FolderManifest = { version: 1, snapshotId: id, projectId, root: preview.root, rootIdentity: filesystemIdentity(preview.root), fingerprint: preview.fingerprint, inspectedAt: preview.inspectedAt, createdAt, revision, files, excluded: [...preview.excluded, ...[...excludedByUser].map(file => ({ path: file, reason: "Deselected before import" }))] };
      const manifestPath = path.join(container, "manifest.json");
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2), { flag: "wx" });
      const snapshot = { id, path: destination, manifestPath, revision, fingerprint: manifest.fingerprint, createdAt };
      const project: Project = { ...(existing || {}), id: projectId, name: existing?.name || path.basename(preview.root), path: destination, namespace: existing?.namespace || `folder_${randomUUID().replaceAll("-", "")}`, baseBranch: "main", ...configuration, createdAt: existing?.createdAt || createdAt, managed: true, autoConfigure: true, source: { kind: "local_folder", location: preview.root, ownership: "application", initialRevision: revision }, folder: { rootIdentity: manifest.rootIdentity, snapshotId: id, snapshots: [...(existing?.folder?.snapshots || []), snapshot] } };
      delete project.readiness; delete project.capabilities;
      project.readiness = await inspectReadiness(project, signal);
      signal?.throwIfAborted();
      const index = existing ? this.store.data.projects.indexOf(existing) : -1;
      if (index >= 0) this.store.data.projects[index] = project; else this.store.data.projects.push(project);
      try { await this.store.save(); } catch (error) { if (index >= 0) this.store.data.projects[index] = existing!; else this.store.data.projects.pop(); throw error; }
      allocated = undefined; this.previews.delete(preview.id);
      return project;
    } finally {
      try {
        if (allocated) {
          const parent = path.resolve(this.store.directory, "folder-snapshots");
          if (path.dirname(path.resolve(allocated)) === parent) await rm(allocated, { recursive: true, force: true });
        }
      } finally { this.unlock(); }
    }
  }

  async candidate(run: Run) {
    const project = this.store.data.projects.find(item => item.id === run.projectId);
    const snapshot = project?.folder?.snapshots.find(item => item.id === run.sourceSnapshotId);
    if (!project || !snapshot) throw new Error("This run has no recorded folder snapshot.");
    const manifest = JSON.parse(await readFile(snapshot.manifestPath, "utf8")) as FolderManifest;
    if (manifest.projectId !== project.id || manifest.snapshotId !== run.sourceSnapshotId || manifest.revision !== run.baseSha || snapshot.revision !== run.baseSha) throw new Error("Run and source manifest identities do not match.");
    if (!["completed", "awaiting_memory", "awaiting_fix"].includes(run.status) || !/^[a-f0-9]{40,64}$/.test(run.candidateSha) || !run.checks.length || run.checks.some(check => check.code !== 0 || check.error || check.commitSha !== run.candidateSha)) throw new Error("Export/apply needs a preserved candidate with passing checks tied to its revision.");
    await rawGit(snapshot.path, ["merge-base", "--is-ancestor", run.baseSha, run.candidateSha]);
    const raw = (await rawGit(snapshot.path, ["diff", "--no-renames", "--name-status", "-z", run.baseSha, run.candidateSha, "--"])).toString("utf8").split("\0").filter(Boolean);
    if (raw.length % 2 || raw.length / 2 > FOLDER_LIMITS.files) throw new Error("Candidate change list is malformed or exceeds the file limit.");
    const changes: { path: string; action: "write" | "delete"; bytes?: Buffer; mode?: number }[] = [];
    let total = 0;
    for (let index = 0; index < raw.length; index += 2) {
      const status = raw[index]; const file = relativePath(raw[index + 1]);
      if (!["A", "M", "D"].includes(status) || folderExclusion(file)) throw new Error(`Cannot export/apply unsupported or excluded change: ${file}`);
      if (status === "D") { changes.push({ path: file, action: "delete" }); continue; }
      const tree = (await rawGit(snapshot.path, ["ls-tree", run.candidateSha, "--", file])).toString();
      if (!/^100(?:644|755) blob /.test(tree)) throw new Error(`Cannot export/apply a link, submodule or special file: ${file}`);
      const bytes = await rawGit(snapshot.path, ["show", `${run.candidateSha}:${file}`]); total += bytes.length;
      if (bytes.length > FOLDER_LIMITS.fileBytes || total > FOLDER_LIMITS.totalBytes || changes.length >= FOLDER_LIMITS.files || hasSecret(bytes)) throw new Error(`Candidate exceeds limits or contains a possible credential: ${file}`);
      changes.push({ path: file, action: "write", bytes, mode: tree.startsWith("100755") ? 0o755 : 0o644 });
    }
    const patch = await rawGit(snapshot.path, ["diff", "--binary", "--no-ext-diff", "--no-textconv", run.baseSha, run.candidateSha, "--"]);
    return { project, snapshot, manifest, changes, patch };
  }

  async export(run: Run): Promise<Buffer> {
    const { manifest, changes, patch } = await this.candidate(run);
    return zip([
      { name: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest, null, 2)) },
      { name: "candidate.patch", bytes: patch },
      { name: "changes.json", bytes: Buffer.from(JSON.stringify({ baseSha: run.baseSha, candidateSha: run.candidateSha, reviewedSha: run.reviewedSha || null, reviewError: run.reviewError, changes: changes.map(({ bytes, ...item }) => ({ ...item, sha256: bytes ? digest(bytes) : null })) }, null, 2)) },
      ...changes.filter(item => item.bytes).map(item => ({ name: `changed-files/${item.path}`, bytes: item.bytes! })),
    ]);
  }

  async apply(run: Run, expected: { candidateSha: string; snapshotId: string }): Promise<FolderApplyResult> {
    this.acquire();
    try {
      if (run.status !== "completed") throw new Error("Finish the run before applying its candidate to the original folder.");
      if (expected.candidateSha !== run.candidateSha || expected.snapshotId !== run.sourceSnapshotId) throw new Error("Candidate changed. Reload and review the current result before applying.");
      const { manifest, changes } = await this.candidate(run);
      const root = await safeRoot(manifest.root);
      if (filesystemIdentity(root) !== manifest.rootIdentity) throw new Error("Original folder identity changed. No files were applied.");
      const result: FolderApplyResult = { status: "conflict", candidateSha: run.candidateSha, snapshotId: manifest.snapshotId, at: new Date().toISOString(), applied: [], conflicts: [] };
      const check = async (file: string) => {
        await safeRoot(root); await safeParents(root, file);
        const initial = manifest.files.find(item => item.path === file);
        if (initial) {
          const item = await bytesAt(root, file);
          if (digest(item.bytes) !== initial.sha256 || (process.platform !== "win32" && item.mode !== initial.mode)) throw new Error("Original file changed since import. Export the patch and resolve it manually.");
        } else {
          const info = await lstat(path.join(root, file)).catch(error => { if (error.code === "ENOENT") return null; throw error; });
          if (info) throw new Error("A file already exists at this new-file destination.");
        }
      };
      for (const change of changes) {
        try { await check(change.path); } catch (error) {
          // Missing parents are acceptable only for additions. Rechecked during installation.
          const initial = manifest.files.find(item => item.path === change.path);
          if (!( !initial && (error as NodeJS.ErrnoException).code === "ENOENT")) result.conflicts.push({ path: change.path, reason: (error as Error).message });
        }
      }
      if (!result.conflicts.length) {
        const backup = path.join(root, `.automatecli-backup-${randomUUID()}`);
        if (changes.length) {
          await mkdir(backup); result.backupDirectory = backup;
          await writeFile(path.join(backup, "apply-record.json"), JSON.stringify({ ...result, originalRoot: root, plan: changes.map(({ bytes: _bytes, ...item }) => item) }, null, 2), { flag: "wx" });
        }
        for (const change of changes) {
          let moved = false; const saved = path.join(backup, change.path); let temporary: string | undefined;
          try {
            await safeRoot(root); await safeParents(root, change.path, true); await check(change.path);
            const target = path.join(root, change.path);
            if (manifest.files.some(item => item.path === change.path)) {
              await mkdir(path.dirname(saved), { recursive: true });
              await rename(target, saved); moved = true;
              const original = manifest.files.find(item => item.path === change.path)!;
              const movedBytes = await bytesAt(backup, change.path);
              if (digest(movedBytes.bytes) !== original.sha256) throw new Error("Original changed during apply; its latest contents are preserved in the backup.");
            }
            await safeRoot(root); await safeParents(root, change.path);
            if (change.action === "write") {
              temporary = path.join(path.dirname(target), `.automatecli-new-${randomUUID()}`);
              await writeFile(temporary, change.bytes!, { flag: "wx", mode: change.mode });
              // Hard-link installation is atomic and refuses to overwrite a concurrently created destination.
              await link(temporary, target); await unlink(temporary); temporary = undefined;
            }
            result.applied.push(change.path);
          } catch (error) {
            result.conflicts.push({ path: change.path, reason: (error as Error).message });
            if (moved) {
              try { await safeRoot(root); await safeParents(root, change.path); await link(saved, path.join(root, change.path)); await unlink(saved); }
              catch { result.conflicts.push({ path: change.path, reason: `The original is preserved at ${saved}. Restore it manually; a destination may now exist.` }); }
            }
            break;
          } finally { if (temporary) await unlink(temporary).catch(() => {}); }
        }
        result.status = result.conflicts.length ? result.applied.length ? "partial" : "conflict" : "applied";
      }
      if (result.backupDirectory) await writeFile(path.join(result.backupDirectory, "apply-result.json"), JSON.stringify(result, null, 2)).catch(() => { result.conflicts.push({ path: "Apply record", reason: "Could not save the backup result record. Original file backups remain in the reported folder." }); if (result.applied.length) result.status = "partial"; });
      run.folderApply = result;
      try { await this.store.save(); } catch { result.conflicts.push({ path: "Application history", reason: "Files may have changed, but application history could not be saved. Inspect the reported backup folder before retrying." }); result.status = result.applied.length ? "partial" : "conflict"; }
      return result;
    } finally { this.unlock(); }
  }
}

// Small dependency-free ZIP writer. Store entries without compression; all names are generated or validated.
function zip(files: { name: string; bytes: Buffer }[]): Buffer {
  const local: Buffer[] = [], directory: Buffer[] = []; let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name); let crc = 0xffffffff;
    for (const byte of file.bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
    crc = (crc ^ 0xffffffff) >>> 0;
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt32LE(crc, 14); header.writeUInt32LE(file.bytes.length, 18); header.writeUInt32LE(file.bytes.length, 22); header.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt32LE(crc, 16); central.writeUInt32LE(file.bytes.length, 20); central.writeUInt32LE(file.bytes.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    local.push(header, name, file.bytes); directory.push(central, name); offset += header.length + name.length + file.bytes.length;
  }
  const central = Buffer.concat(directory); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, central, end]);
}
