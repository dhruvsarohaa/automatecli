import { createHash } from "node:crypto";
import { lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { FolderImports } from "../server/folder-imports";
import type { FolderApplyHooks } from "../server/folder-apply-journal";
import { filesystemIdentity } from "../server/projects";
import { Store } from "../server/store";
import type { FolderManifest, FolderSnapshot } from "../server/types";
import { localPath, readLocalRunnerFile, RunnerPolicyError } from "./runner-local-files";
import { runnerGitBytes, type RunnerRepositoryPolicy, type StagedRunnerTask } from "./runner-policy";

export function runnerFolderImports(store: Store, entry: RunnerRepositoryPolicy, git: string, environment: string, hooks?: FolderApplyHooks) {
  return new FolderImports(store, hooks, {
    git: async (cwd, args, signal) => {
      const root = await localPath(store.directory, "directory");
      const resolved = await localPath(cwd, "directory");
      const relative = path.relative(root, resolved);
      // A staged import lives under its store. The attempt's imported repository is the sibling of its work store.
      if (path.isAbsolute(relative) || relative.startsWith(`..${path.sep}`) || relative === "..") {
        if (resolved !== path.join(path.dirname(root), "repo") || root !== path.join(environment, "work")) {
          throw new RunnerPolicyError("Folder Git commands require a runner-owned copy.");
        }
      }
      return runnerGitBytes(git, resolved, args, environment, signal);
    },
    project: { id: entry.projectId, name: entry.alias, language: "JavaScript", setup: [], checks: entry.checks.map(check => ({ command: process.execPath, args: check.args })) },
  });
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
async function folderIdentity(root: string) {
  const info = await lstat(root, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw new RunnerPolicyError("The original folder changed identity.");
  return { rootDevice: info.dev.toString(), rootInode: info.ino.toString() };
}

export async function stageRunnerFolder(directory: string, runId: string, entry: RunnerRepositoryPolicy, root: string, git: string) {
  const identity = await folderIdentity(root);
  const data = path.join(directory, `folder-${runId}`);
  await mkdir(data, { mode: 0o700 });
  const store = new Store(data);
  try {
    await store.load();
    const imports = runnerFolderImports(store, entry, git, data);
    const preview = await imports.inspect(root);
    const imported = new Set(preview.files.map(file => file.path));
    if (preview.blockers.length || preview.files.length > 2_000 || preview.totalBytes > 33_554_432 ||
      [...entry.files, ...entry.checks.map(check => check.args[0])].some(file => !imported.has(file))) {
      throw new RunnerPolicyError("The folder exceeds runner bounds or an approved file was excluded. Check the selected folder and policy.");
    }
    const project = await imports.create({ inspectionId: preview.id, fingerprint: preview.fingerprint });
    const after = await folderIdentity(root);
    if (after.rootDevice !== identity.rootDevice || after.rootInode !== identity.rootInode) throw new RunnerPolicyError("The original folder changed while staging.");
    const snapshot = project.folder!.snapshots[0];
    return { ...snapshot, ...identity, manifestDigest: sha256(await readLocalRunnerFile(snapshot.manifestPath, 8 * 1024 * 1024)) };
  } finally { await store.close(); }
}

export async function loadRunnerFolder(directory: string, record: StagedRunnerTask, root: string) {
  if (!record.folder) throw new RunnerPolicyError("The staged folder reference is missing.");
  const current = await folderIdentity(root);
  if (current.rootDevice !== record.folder.rootDevice || current.rootInode !== record.folder.rootInode) throw new RunnerPolicyError("The original folder changed identity.");
  const container = path.join(directory, `folder-${record.runId}`, "folder-snapshots", record.folder.snapshotId);
  const manifestPath = path.join(container, "manifest.json");
  const bytes = await readLocalRunnerFile(manifestPath, 8 * 1024 * 1024);
  if (sha256(bytes) !== record.folder.manifestDigest) throw new RunnerPolicyError("The staged folder manifest changed.");
  const manifest = JSON.parse(bytes.toString("utf8")) as FolderManifest;
  if (manifest.version !== 1 || manifest.snapshotId !== record.folder.snapshotId || manifest.root !== root ||
    manifest.rootIdentity !== filesystemIdentity(root) || manifest.projectId !== record.projectId || manifest.revision !== record.baseSha) {
    throw new RunnerPolicyError("The staged folder no longer matches its local approval.");
  }
  const snapshot: FolderSnapshot = { id: manifest.snapshotId, path: await localPath(path.join(container, "source"), "directory"),
    manifestPath, revision: manifest.revision, fingerprint: manifest.fingerprint, createdAt: manifest.createdAt };
  return { snapshot, rootIdentity: manifest.rootIdentity };
}
