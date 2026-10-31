import { mkdir, readFile, realpath, lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { generateText, jsonResponse, type TextGenerator } from "../text-model";
import { allowedContextFile, assertModelAccess } from "../context-policy";
import { git, redact } from "../process";
import type { RepairEngine } from "./types";
const patchSchema = z.object({ files: z.array(z.object({ path: z.string().min(1).max(500), content: z.string().max(100000) })).min(1).max(12) });
export class ScopedPatchRepairEngine implements RepairEngine {
  readonly id = "scoped-patch";
  readonly name = "Scoped implementation model";
  constructor(private generate: TextGenerator = generateText) {}
  async repair(run: Parameters<RepairEngine["repair"]>[0], project: Parameters<RepairEngine["repair"]>[1], options: Parameters<RepairEngine["repair"]>[2] = {}) {
    assertModelAccess(project, run.settings);
    const root = await realpath(run.worktree);
    const safe = async (file: string, reading = false) => {
      if (path.isAbsolute(file) || file.includes("\\") || file.split("/").some(part => ["..", ".git", ".patchrecall", ".env", ".engines"].includes(part)) || /(^|\/)(?:\.env[^/]*|credentials?[^/]*|[^/]*\.(?:pem|key|p12))$/i.test(file) || !allowedContextFile(project, file)) throw new Error("Model requested a file outside approved source paths.");
      const target = path.resolve(root, file);
      if (!target.startsWith(root + path.sep)) throw new Error("Unsafe candidate path.");
      if (reading) { const resolved = await realpath(target); if (!resolved.startsWith(root + path.sep) || (await lstat(target)).isSymbolicLink()) throw new Error("Scoped source cannot follow external links."); }
      return target;
    };
    const candidates = (await git(run.worktree, ["ls-files", "-z"], options.signal)).split("\0").filter(file => file && allowedContextFile(project, file) && /\.(?:[cm]?[jt]sx?|py|java|go|rs|cs|md|json|css|html)$/.test(file));
    const terms = run.task.toLowerCase().match(/[a-z0-9_]+/g) || [];
    const prepared = new Map((run.contextPacket?.files || []).map((file, index) => [file, index]));
    candidates.sort((a, b) => (prepared.get(a) ?? 1000) - (prepared.get(b) ?? 1000) || terms.filter(term => b.toLowerCase().includes(term)).length - terms.filter(term => a.toLowerCase().includes(term)).length || a.localeCompare(b));
    const files: { path: string; content: string }[] = [];
    let sourceCharacters = 0;
    for (const file of candidates.slice(0, 8)) {
      const target = await safe(file, true), content = redact(await readFile(target, "utf8"));
      if (content.length > 48000 || sourceCharacters + content.length > 48000) continue;
      files.push({ path: file, content }); sourceCharacters += content.length;
    }
    if (candidates.length && !files.length) throw new Error("Approved source exceeds the scoped context budget. Select smaller files or split this task.");
    const generated = await this.generate(run.settings, `Implement only the current task using the selected source below. No tools are available. Return JSON only: {"files":[{"path":"approved relative path","content":"complete updated file"}]}. Include only modified files; never invent hidden source. New files must stay inside these allowed prefixes: ${JSON.stringify(project.contextPaths)}.\n${run.contextPacket?.text || run.task}\nImplementation plan: ${run.implementationPlan || "Use the task constraints"}\nFeedback: ${(options.feedback || "").slice(0, 4000)}\nSelected files:\n${JSON.stringify(files)}`, options.signal);
    const patch = patchSchema.parse(jsonResponse(generated));
    const targets = await Promise.all(patch.files.map(async file => ({ file, target: await safe(file.path) })));
    // Reject an entire response before writing if it tries to modify unshared
    // existing source. New parent paths must also resolve inside the worktree.
    for (const { file, target } of targets) {
      const existing = await lstat(target).catch(() => undefined);
      if (existing && (!files.some(source => source.path === file.path) || existing.isSymbolicLink())) throw new Error("Model tried to replace an existing file that was not shared.");
      let parent = path.dirname(target);
      while (!(await lstat(parent).catch(() => undefined))) parent = path.dirname(parent);
      const resolved = await realpath(parent); if (resolved !== root && !resolved.startsWith(root + path.sep)) throw new Error("Patch parent leaves the worktree.");
    }
    for (const { file, target } of targets) { await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, file.content); }
    return { code: 0, output: `Applied ${patch.files.length} validated file(s) from the scoped model.`, stdout: "" };
  }
}
