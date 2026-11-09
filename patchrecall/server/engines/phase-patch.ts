import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rmdir, unlink, writeFile, link } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { allowedContextFile } from "../context-policy";
import { git, redact } from "../process";
import type { ImplementationPhase, Project, Run } from "../types";

export class PhasePatchError extends Error {}
/** Every edit in the reply left its file exactly as it was: the model found nothing to change, said with an edit instead of noChangeNeeded. */
export class UnchangedPatchError extends PhasePatchError {
  constructor(readonly paths: string[]) { super(`Patch does not change ${paths.join(", ")}.`); }
}
export class PhaseRollbackError extends PhasePatchError {}
const hash = (text: Buffer | string) => createHash("sha256").update(text).digest("hex");
const replacements = z.object({ search: z.string().max(8000), replace: z.string().max(8000) }).strict();
const patchSchema = z.object({ edits: z.array(z.union([
  z.object({ path: z.string().min(1).max(500), baseHash: z.string().regex(/^[a-f0-9]{64}$/), changes: z.array(replacements).min(1).max(12) }).strict(),
  z.object({ path: z.string().min(1).max(500), baseHash: z.null(), content: z.string().min(1).max(12000) }).strict(),
])).min(1).max(6) }).strict();
const supported = /\.(?:[cm]?[jt]sx?|py|java|go|rs|cs|md|json|css|html|ya?ml|toml|sql)$/i;
const forbidden = /(?:^|\/)(?:\.git|\.patchrecall|\.engines|node_modules|\.venv|\.next|dist|build|target|vendor|coverage)(?:\/|$)|(?:^|\/)(?:\.env[^/]*|credentials?[^/]*|secrets?(?:\.[^/]*)?|id_rsa[^/]*|[^/]*\.(?:pem|key|p12|pfx))$/i;
function safeRelative(project: Project, file: string) {
  if (path.isAbsolute(file) || /[\\:\0]/.test(file) || file.split("/").some(part => !part || part === "." || part === "..") || forbidden.test(file) || !supported.test(file) || !allowedContextFile(project, file)) throw new PhasePatchError(`Phase path is not permitted: ${file}`);
}
async function stat(file: string) { try { return await lstat(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; } }
async function safeTarget(root: string, project: Project, file: string) {
  safeRelative(project, file);
  const target = path.resolve(root, file), relative = path.relative(root, target);
  if (!relative || path.isAbsolute(relative) || relative.startsWith(".." + path.sep)) throw new PhasePatchError("Phase path leaves the candidate.");
  let current = root;
  for (const part of file.split("/")) {
    current = path.join(current, part); const entry = await stat(current);
    if (entry?.isSymbolicLink()) throw new PhasePatchError(`Phase paths cannot follow symlinks: ${file}`);
    if (entry && current !== target && !entry.isDirectory()) throw new PhasePatchError(`Phase parent is not a directory: ${file}`);
  }
  return target;
}
type Snapshot = { path: string; bytes?: Buffer; baseHash: string | null; mode?: number };
export type PhasePatchContext = { root: string; project: Project; snapshots: Map<string, Snapshot>; files: { path: string; baseHash: string | null; excerpts: { startLine: number; text: string }[] }[]; omittedFiles: number };
function references(text: string) {
  return [...text.matchAll(/`([^`\r\n]+)`/g)].map(match => match[1].trim()).filter(file => supported.test(file));
}
function excerpts(source: string, terms: string[], budget: number) {
  const lines = source.split(/(?<=\n)/), offsets: number[] = []; let offset = 0;
  for (const line of lines) { offsets.push(offset); offset += line.length; }
  const selected = new Set<number>();
  for (let i = 0; i < Math.min(14, lines.length); i++) selected.add(i);
  for (let i = 0; i < lines.length && selected.size < 140; i++) if (terms.some(term => lines[i].toLowerCase().includes(term))) for (let j = Math.max(0, i - 5); j <= Math.min(lines.length - 1, i + 12); j++) selected.add(j);
  const result: { startLine: number; text: string }[] = [];
  for (const index of [...selected].sort((a, b) => a - b)) {
    if (budget <= 0) break;
    const text = redact(lines[index]).slice(0, budget); budget -= text.length;
    const last = result.at(-1);
    if (last && offsets[index] === offsets[last.startLine - 1] + last.text.length) last.text += text;
    else result.push({ startLine: index + 1, text });
  }
  return result;
}
export async function preparePhasePatch(run: Run, project: Project, phase: ImplementationPhase, signal?: AbortSignal): Promise<PhasePatchContext> {
  signal?.throwIfAborted();
  const root = await realpath(run.worktree);
  const tracked = (await git(root, ["ls-files", "-z"], signal)).split("\0").filter(Boolean);
  const explicit = (phase.permittedFiles?.length ? phase.permittedFiles : references(phase.title + "\n" + phase.description)).map(file => {
    if (file.includes("/") || tracked.includes(file)) return file;
    const matches = tracked.filter(target => path.posix.basename(target) === file);
    if (matches.length > 1) throw new PhasePatchError(`Ambiguous phase target: ${file}. Use the full relative path.`);
    return matches[0] || file;
  });
  const permitted = references(run.implementationPlan?.match(/### Permitted Files\s*([\s\S]*?)(?:\n###|\n---|$)/i)?.[1] || "");
  const terms = [...new Set((phase.title + " " + phase.description).toLowerCase().match(/[a-z][a-z0-9_]{3,}/g) || [])].filter(term => !["this", "that", "with", "from", "phase", "files", "should", "using"].includes(term));
  const rank = (file: string) => terms.filter(term => file.toLowerCase().includes(term)).length;
  const prepared = new Map((run.contextPacket?.files || []).map((file, index) => [file, index]));
  const candidates = explicit.length ? explicit : permitted.length ? permitted : tracked.filter(file => supported.test(file) && !forbidden.test(file) && allowedContextFile(project, file)).sort((a, b) => (prepared.get(a) ?? 1000) - (prepared.get(b) ?? 1000) || rank(b) - rank(a) || a.localeCompare(b));
  const targets = [...new Set(candidates)];
  if ((explicit.length || permitted.length) && targets.length > 6) throw new PhasePatchError("Split this phase: at most six explicitly targeted files can be edited together.");
  const snapshots = new Map<string, Snapshot>(), files: PhasePatchContext["files"] = [];
  let omittedFiles = Math.max(0, targets.length - 6);
  for (const file of targets.slice(0, 6)) {
    signal?.throwIfAborted();
    const target = await safeTarget(root, project, file), entry = await stat(target);
    if (!entry) { snapshots.set(file, { path: file, baseHash: null }); files.push({ path: file, baseHash: null, excerpts: [] }); continue; }
    if (!entry.isFile() || entry.size > 1000000) throw new PhasePatchError(`Split this phase: ${file} exceeds the source-file budget or is not a regular file.`);
    const bytes = await readFile(target), source = bytes.toString("utf8");
    if (!Buffer.from(source, "utf8").equals(bytes)) throw new PhasePatchError(`Phase source is not UTF-8: ${file}`);
    if (source.includes("\0") || /-----BEGIN [\w ]*PRIVATE KEY-----/.test(source)) throw new PhasePatchError(`Phase source contains binary or private-key material: ${file}`);
    const baseHash = hash(bytes);
    snapshots.set(file, { path: file, bytes, baseHash, mode: entry.mode });
    files.push({ path: file, baseHash, excerpts: excerpts(source, terms, Math.floor(18000 / Math.min(targets.length, 6))) });
  }
  if (!files.length) throw new PhasePatchError("No permitted source could be selected. Give this phase explicit relative file paths.");
  return { root, project, snapshots, files, omittedFiles };
}
export async function applyPhasePatch(context: PhasePatchContext, response: unknown, options: { signal?: AbortSignal; rename?: typeof rename } = {}) {
  options.signal?.throwIfAborted();
  if (JSON.stringify(response).length > 32000) throw new PhasePatchError("Split this phase: the edit response exceeds the patch budget.");
  const parsed = patchSchema.parse(response), seen = new Set<string>(), unchanged: string[] = [];
  const planned: { snapshot: Snapshot; target: string; output: string; temporary?: string; backup?: string; installed?: boolean }[] = [];
  for (const edit of parsed.edits) {
    const target = await safeTarget(context.root, context.project, edit.path), snapshot = context.snapshots.get(edit.path);
    const identity = process.platform === "win32" ? target.toLowerCase() : target;
    if (!snapshot || seen.has(identity)) throw new PhasePatchError("Patch contains an unshared or duplicate phase target.");
    seen.add(identity);
    if (edit.baseHash !== snapshot.baseHash) throw new PhasePatchError(`Stale source hash: ${edit.path}`);
    let output: string;
    if ("content" in edit) output = edit.content;
    else {
      const source = snapshot.bytes!.toString("utf8"), crlf = source.includes("\r\n") && !/(?<!\r)\n/.test(source);
      const newline = (value: string) => crlf ? value.replace(/\r?\n/g, "\r\n") : value;
      const changes = edit.changes.map(change => {
        const search = newline(change.search), start = source.indexOf(search);
        const emptySourceInsertion = source.length === 0 && search.length === 0 && edit.changes.length === 1;
        if (!emptySourceInsertion && (!search.length || start < 0 || source.indexOf(search, start + 1) >= 0)) throw new PhasePatchError(`Edit must match exactly once in ${edit.path}. Add more surrounding source.`);
        return { start, end: start + search.length, replace: newline(change.replace) };
      }).sort((a, b) => a.start - b.start);
      for (let i = 1; i < changes.length; i++) if (changes[i].start < changes[i - 1].end) throw new PhasePatchError(`Overlapping edits in ${edit.path}.`);
      output = source;
      for (const change of changes.reverse()) output = output.slice(0, change.start) + change.replace + output.slice(change.end);
      // An edit that replaces text with the same text changes nothing; leave that file alone and apply the others.
      if (output === source) { unchanged.push(edit.path); continue; }
    }
    planned.push({ snapshot, target, output });
  }
  if (!planned.length && unchanged.length) throw new UnchangedPatchError(unchanged);
  const fresh = async (item: typeof planned[number]) => {
    await safeTarget(context.root, context.project, item.snapshot.path);
    const entry = await stat(item.target);
    if (item.snapshot.baseHash === null ? !!entry : !entry?.isFile() || hash(await readFile(item.target)) !== item.snapshot.baseHash) throw new PhasePatchError(`Source changed while building this phase: ${item.snapshot.path}`);
  };
  for (const item of planned) await fresh(item);
  const move = options.rename || rename, createdDirectories: string[] = [];
  try {
    for (const item of planned) {
      options.signal?.throwIfAborted();
      let current = context.root;
      for (const part of item.snapshot.path.split("/").slice(0, -1)) {
        current = path.join(current, part);
        if (!(await stat(current))) { await mkdir(current); createdDirectories.push(current); }
      }
      await safeTarget(context.root, context.project, item.snapshot.path);
      item.temporary = path.join(path.dirname(item.target), `.automatecli-${randomUUID()}.tmp`);
      await writeFile(item.temporary, item.output, { flag: "wx", mode: item.snapshot.mode ?? 0o600 });
    }
    for (const item of planned) {
      options.signal?.throwIfAborted(); await fresh(item);
      if (item.snapshot.baseHash !== null) {
        const backup = path.join(path.dirname(item.target), `.automatecli-${randomUUID()}.bak`);
        await move(item.target, backup); item.backup = backup;
        await move(item.temporary!, item.target);
      } else { await link(item.temporary!, item.target); await unlink(item.temporary!); }
      item.installed = true;
    }
    options.signal?.throwIfAborted();
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const item of [...planned].reverse()) try {
      if (item.installed) { if (hash(await readFile(item.target)) !== hash(item.output)) throw new Error("Concurrent edit prevents rollback"); await unlink(item.target); }
      if (item.backup) { if (await stat(item.target)) throw new Error("Concurrent file prevents rollback"); await move(item.backup, item.target); item.backup = undefined; }
    } catch { rollbackErrors.push(item.snapshot.path); }
    if (rollbackErrors.length) throw new PhaseRollbackError(`Patch failed; recovery copies retained for: ${rollbackErrors.join(", ")}`);
    throw new PhasePatchError(`Patch rejected; candidate restored: ${(error as Error).message}`);
  } finally {
    for (const item of planned) if (item.temporary) await unlink(item.temporary).catch(() => {});
    for (const directory of [...createdDirectories].reverse()) await rmdir(directory).catch(() => {});
  }
  for (const item of planned) if (item.backup) await unlink(item.backup).catch(() => {});
  return { files: planned.map(item => item.snapshot.path), edits: parsed.edits.reduce((n, edit) => n + ("changes" in edit ? edit.changes.length : 1), 0) };
}
