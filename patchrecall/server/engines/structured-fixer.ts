import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, lstat, writeFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { openaiEndpoint, modelJson } from "../model-endpoint";
import { bareModelName } from "../endpoint-forms";
import { explainModelFailure, isLoopbackHost, modelDeadline, settingTimeoutMs } from "../model-timeout";
import { git, execute, redact } from "../process";
import { gitEnvironment } from "../env";
import { FIXER_SYSTEM, sensitiveTrainingText, trainingProtected } from "../learning";
import { ModelReviewEngine } from "./model-review";
import { allowedContextFile, assertModelAccess } from "../context-policy";
import type { RepairEngine, RepairOptions } from "./types";
import type { Project, Run, Settings } from "../types";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const responseSchema = z.object({ base: z.string(), edits: z.array(z.object({ file: z.string(), before_sha256: z.string().regex(/^[a-f0-9]{64}$/), content: z.string().max(32000) }).strict()).min(1).max(24) }).strict();
async function text(run: Run, args: string[], signal?: AbortSignal) {
  const result = await execute({ command: "git", args: ["--literal-pathspecs", ...args] }, { cwd: run.worktree, signal, inheritEnv: false, env: gitEnvironment(), timeoutMs: 15000 });
  if (result.code || result.stdout.includes("[redacted]")) throw new Error("Source cannot be supplied completely and safely to the fixer.");
  return result.stdout;
}
async function safeFile(root: string, file: string) {
  if (!file || file.includes("\\") || file.includes(":" ) || file.split("/").some(part => !part || part === "." || part === "..") || /[\x00-\x1f]/.test(file)) throw new Error("Invalid source path.");
  let current = root;
  for (const part of file.split("/")) { current = path.join(current, part); if ((await lstat(current)).isSymbolicLink()) throw new Error("Linked source cannot be edited by the structured fixer."); }
  const relative = path.relative(await realpath(root), await realpath(current));
  if (relative.startsWith("..") || path.isAbsolute(relative) || !(await lstat(current)).isFile()) throw new Error("Source is outside the managed worktree.");
  return current;
}
export class StructuredFixerEngine implements RepairEngine {
  readonly id = "automatecli-fixer";
  readonly name = "AutomateCLI structured fixer (configured model)";
  async checkReadiness(settings: Settings) {
    try { openaiEndpoint(settings.codingBaseUrl || ""); if (!settings.model.trim()) throw new Error("Choose the fixer model ID."); return { ready: true, verified: false, detail: "Structured fixer endpoint configured. Actual generation and candidate checks establish access; this is not evidence of trained weights." }; }
    catch (error) { return { ready: false, detail: (error as Error).message }; }
  }
  async repair(run: Run, project: Project, options: RepairOptions = {}) {
    if (run.kind === "ask") throw new Error("The structured fixer supports repair tasks. Select Aider for repository questions.");
    assertModelAccess(project, run.settings);
    const base = await git(run.worktree, ["rev-parse", "HEAD"], options.signal);
    if (await git(run.worktree, ["diff", "HEAD", "--name-only"], options.signal)) throw new Error("Managed source changed before the structured request.");
    const names = (await text(run, ["ls-tree", "-r", "--name-only", "-z", base], options.signal)).split("\0").filter(file => file && !trainingProtected(file) && allowedContextFile(project, file));
    if (!names.length || names.length > 24) throw new Error("Structured fixer v1 requires 1–24 non-test source files. Use Aider for larger projects; context is never silently truncated.");
    const sources = [];
    for (const file of names) {
      if (!/^100(?:644|755) blob /.test(await text(run, ["ls-tree", base, "--", file], options.signal))) throw new Error("Structured fixer requires regular committed source.");
      const target = await safeFile(run.worktree, file);
      if ((await lstat(target)).size > 16000) throw new Error("Source exceeds the bounded text limit.");
      // Git may check out CRLF even when the committed blob uses LF. Hash the supplied working bytes.
      const content = await readFile(target, "utf8");
      if (Buffer.byteLength(content) > 16000 || content.includes("\0") || sensitiveTrainingText(content)) throw new Error("Source exceeds safe text/context limits.");
      sources.push({ file, content, sha256: sha(content) });
    }
    const scoped = project.contextPolicy === "scoped";
    const context = { task: run.task, base, sources, baseline: run.baseline?.checks.map(check => ({ command: scoped ? undefined : check.command, code: check.code, output: scoped ? undefined : check.output.slice(-2000) })), feedback: scoped ? "Raw validation and review logs remain local. Use the supplied source and check exit codes." : options.feedback || "", memory: scoped ? [] : run.facts.map(fact => ({ fact: fact.fact, source: fact.source })).slice(0, 8) };
    if (Buffer.byteLength(JSON.stringify(context)) > 64000 || [run.task, options.feedback || "", ...run.facts.map(fact => fact.fact), ...(run.baseline?.checks.map(check => check.output) || [])].some(sensitiveTrainingText)) throw new Error("Fixer context exceeds limits or contains possible sensitive content.");
    const endpoint = openaiEndpoint(run.settings.codingBaseUrl || "");
    const limit = { ms: settingTimeoutMs(run.settings), local: isLoopbackHost(endpoint.hostname), fromSetting: true }, deadline = modelDeadline(limit.ms, options.signal);
    const data = await modelJson(new URL("chat/completions", endpoint), { method: "POST", headers: { "Content-Type": "application/json", "X-AutomateCLI-Scope": run.id, ...(process.env.AUTOMATECLI_FIXER_API_KEY ? { Authorization: `Bearer ${process.env.AUTOMATECLI_FIXER_API_KEY}` } : {}) }, body: JSON.stringify({ model: bareModelName(run.settings.model), stream: false, temperature: 0, max_tokens: 4096, response_format: { type: "json_object" }, messages: [{ role: "system", content: FIXER_SYSTEM }, { role: "user", content: JSON.stringify(context) }] }) }, deadline.signal).catch(error => { throw explainModelFailure(error, deadline, { step: "Editing the code", model: run.settings.model, limit, settings: run.settings }); }) as { choices?: { finish_reason: string; message: { content: string; tool_calls?: unknown[]; refusal?: unknown } }[] };
    if (options.artifactsFolder) await writeFile(path.join(options.artifactsFolder, `structured-fixer-${run.attempt}.response.json`), redact(JSON.stringify(data, null, 2)));
    const choice = data.choices?.[0];
    if (data.choices?.length !== 1 || choice?.finish_reason !== "stop" || choice.message.tool_calls?.length || choice.message.refusal) throw new Error("Fixer output was incomplete, refused or used tools; no edits were applied.");
    const reply = responseSchema.parse(JSON.parse(choice.message.content));
    if (reply.base !== base || await git(run.worktree, ["rev-parse", "HEAD"], options.signal) !== base || await git(run.worktree, ["diff", "HEAD", "--name-only"], options.signal) || new Set(reply.edits.map(edit => edit.file)).size !== reply.edits.length) throw new Error("Fixer candidate identity or edit list does not match the request.");
    for (const edit of reply.edits) {
      const source = sources.find(source => source.file === edit.file);
      if (!source || trainingProtected(edit.file) || source.sha256 !== edit.before_sha256 || sensitiveTrainingText(edit.content) || edit.content.includes("\0")) throw new Error("Fixer returned an unknown, protected, stale or sensitive edit.");
      const target = await safeFile(run.worktree, edit.file);
      if (sha(await readFile(target, "utf8")) !== source.sha256) throw new Error("Source changed during inference; no edits were applied.");
    }
    for (const edit of reply.edits) {
      options.signal?.throwIfAborted();
      const target = await safeFile(run.worktree, edit.file); const temporary = target + `.automatecli-${randomUUID()}`;
      try { await writeFile(temporary, edit.content, { flag: "wx", mode: (await lstat(target)).mode & 0o777 }); await rename(temporary, target); }
      finally { await unlink(temporary).catch(() => {}); }
    }
    return { code: 0, output: `${reply.edits.length} structured source edit(s) applied in the managed worktree. Validation still required.` };
  }
}
export class AutomateCLIReviewEngine extends ModelReviewEngine {
  readonly id = "automatecli-reviewer";
  readonly name = "AutomateCLI reviewer (configured model)";
  async checkReadiness(project: Project, settings: Settings, signal?: AbortSignal) {
    const item = await super.checkReadiness(project, settings, signal, { probeModel: false });
    if (item.status !== "action_required") item.detail = "Reviewer model is listed. Pipeline/gateway access is established by the actual bounded candidate request, not a synthetic readiness answer. No trained weights or live generation are implied.";
    return item;
  }
}
