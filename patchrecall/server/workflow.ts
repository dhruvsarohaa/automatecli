import { mkdir, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { Store } from "./store";
import { CommandExecutionError, git, redact } from "./process";
import { GraphitiMemory, type MemoryEngine } from "./memory";
import { type RepairEngine, type ReviewEngine, getDefaultRegistry } from "./engines";
import { autoConfigure } from "./projects";
import { checkReadiness, emptyMemoryReadiness, isTransientFailure, retryTransient } from "./readiness";
import { executeProject } from "./project-execution";
import { MemoryJournal } from "./memory-journal";
import { checkPassed, extractObservations } from "./diagnostics";
import type { CheckResult, Fact, PhaseId, Project, Run, Settings } from "./types";

const iso = () => new Date().toISOString();
export class Workflow {
  controllers = new Map<string, AbortController>();
  activeTasks = new Map<string, Promise<void>>();
  private starting = false;
  private stopping = false;
  journal: MemoryJournal;
  customRepairEngine?: RepairEngine;
  customReviewEngine?: ReviewEngine;

  constructor(
    public store: Store,
    public memory: MemoryEngine = new GraphitiMemory(),
    repairEngine?: RepairEngine,
    reviewEngine?: ReviewEngine,
  ) {
    this.customRepairEngine = repairEngine;
    this.customReviewEngine = reviewEngine;
    this.journal = new MemoryJournal(store, () => this.memory);
  }

  getRepairEngine(settings?: Settings): RepairEngine {
    if (this.customRepairEngine) return this.customRepairEngine;
    const engineId = settings?.engineRegistry?.repair || this.store.data.settings?.engineRegistry?.repair;
    return getDefaultRegistry().getRepair(engineId);
  }

  getReviewEngine(settings?: Settings): ReviewEngine {
    if (this.customReviewEngine) return this.customReviewEngine;
    const engineId = settings?.engineRegistry?.review || this.store.data.settings?.engineRegistry?.review;
    return getDefaultRegistry().getReview(engineId);
  }

  get repairEngine(): RepairEngine {
    return this.getRepairEngine();
  }

  get reviewEngine(): ReviewEngine {
    return this.getReviewEngine();
  }
  async event(run: Run, phase: PhaseId, message: string) {
    run.updatedAt = iso(); run.events.push({ at: iso(), phase, message: redact(message).slice(-16_000) });
    if (run.events.length > 600) run.events.splice(0, run.events.length - 600);
    await this.store.save();
  }
  async phase(run: Run, id: PhaseId, status: Run["phases"][number]["status"], detail: string) {
    Object.assign(run.phases.find(phase => phase.id === id)!, { status, detail });
    await this.event(run, id, detail);
  }
  project(run: Run) { const project = this.store.data.projects.find(p => p.id === run.projectId); if (!project) throw new Error("Repository is no longer registered."); return project; }
  artifacts(run: Run) { return path.join(this.store.directory, "runs", run.id); }
  candidateGit(run: Run, args: string[], signal?: AbortSignal) { return git(run.worktree, ["-c", `core.excludesFile=${path.join(this.artifacts(run), "generated-excludes")}`, ...args], signal); }
  busy() { return this.stopping || this.starting || this.controllers.size > 0; }
  stopAdmitting() { this.stopping = true; }
  async shutdown(deadlineMs = 10_000) {
    this.stopAdmitting();
    this.journal.stop();
    for (const controller of this.controllers.values()) {
      controller.abort();
    }
    const pending = Array.from(this.activeTasks.values());
    const cleanup = Promise.all(pending);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Workflow shutdown deadline exceeded")), deadlineMs);
      timer.unref();
    });
    try {
      await Promise.race([cleanup, timeout]);
    } catch (err) {
      console.error("Workflow shutdown cleanup / timeout:", redact((err as Error).message));
    } finally {
      if (timer) clearTimeout(timer);
    }
    await this.store.save();
  }
  async recoverInterrupted() {
    await this.journal.reconcile();
    for (const run of this.store.data.runs) if (run.status === "blocked" && run.error?.includes("application stopped")) await this.journal.capture(run, "diagnostic", undefined, { defer: true });
  }
  async create(project: Project, task: string, kind: "change" | "ask" = "change") {
    if (this.stopping) throw new Error("Application is shutting down. No new runs can be admitted.");
    if (this.busy()) throw new Error("Another run is executing. Wait for it or stop it first.");
    this.starting = true;
    try {
    const dirty = await git(project.path, ["status", "--porcelain"]);
    const baseSha = await git(project.path, ["rev-parse", "--verify", "HEAD^{commit}"]).catch(() => { throw new Error("This repository has no committed source yet. Add an initial commit before starting; AutomateCLI never commits your existing files or credentials automatically."); });
    const head = baseSha;
    if (kind === "change" && project.autoConfigure) await autoConfigure(project, head);
    if (kind === "change" && !project.checks.length) throw new Error("No validation command could be detected. Configure a check in Repository settings; no passing-test claim can be made without one.");
    if (!this.store.data.settings.model) throw new Error("Choose an Aider model in Engines first.");
    const id = randomUUID();
    const comparisonBranch = `patchrecall/base-${id.slice(0, 8)}`;
    await git(project.path, ["branch", comparisonBranch, head]);
    const run: Run = { id, kind, projectId: project.id, projectName: project.name, task, createdAt: iso(), updatedAt: iso(), status: "running",
      phases: (["prepare", "diagnose", "recall", "edit", "validate", "review", "remember"] as PhaseId[]).map(id => ({ id, status: "pending", detail: "Waiting" })),
      attempt: 0, branch: `patchrecall/${id.slice(0, 8)}`, worktree: path.join(this.store.directory, "worktrees", id), baseSha,
      candidateSha: "", reviewedSha: "", comparisonBranch, originalDirty: Boolean(dirty), memoryReceipts: [], settings: structuredClone(this.store.data.settings), facts: [], findings: [], checks: [], diff: "", changedFiles: [], events: [],
      baseline: { startedAt: iso(), plan: structuredClone(project.checks), checks: [] }, validationRuntime: structuredClone(project.runtime) };
    this.store.data.runs.unshift(run); await this.store.save();
    this.launch(run, async signal => {
      await this.phase(run, "prepare", "running", "Creating a clean worktree and installing configured dependencies");
      if (dirty) await this.event(run, "prepare", "Your local edits are preserved. This candidate uses committed HEAD and excludes uncommitted changes.");
      await mkdir(path.dirname(run.worktree), { recursive: true });
      await mkdir(this.artifacts(run), { recursive: true });
      await writeFile(path.join(this.artifacts(run), "generated-excludes"), [".aider*", "node_modules/", ".venv/", "__pycache__/", ".pytest_cache/", "target/", "build/", "dist/", ".env", ".env.local"].join("\n") + "\n");
      await git(project.path, ["worktree", "add", "-b", run.branch, run.worktree, head], signal);
      for (const command of kind === "ask" ? [] : project.setup) {
        await this.event(run, "prepare", `Preparing worktree: ${command.command} ${command.args.join(" ")}`);
        const result = await executeProject(command, project, run.worktree, { signal, timeoutMs: run.settings.timeoutSeconds * 1000 });
        await this.event(run, "prepare", result.output);
        if (result.code !== 0) throw new Error("Worktree setup failed. Inspect the activity log and repository setup commands.");
      }
      await this.assertBaselineSource(run, signal);
      await this.phase(run, "prepare", "done", "Worktree prepared from committed HEAD; original checkout preserved");
      if (kind === "ask") {
        delete run.baseline;
        for (const phase of ["diagnose", "validate", "review", "remember"] as const) {
          await this.phase(run, phase, "skipped", "Read-only question: no code changes, checks, hosted review or verified-memory write.");
        }
        await this.phase(run, "recall", "done", "Answer grounded in bounded committed-source excerpts; graph access is not required for a source question.");
        await this.phase(run, "edit", "running", "Reading committed repository source and answering your question");
        const result = await this.edit(run, signal);
        await this.assertBaselineSource(run, signal);
        if (await this.candidateGit(run, ["status", "--porcelain"], signal)) throw new Error("The question engine modified the repository. Its answer was not accepted.");
        if (!result.answer?.trim()) throw new Error("The question engine returned no answer.");
        run.answer = result.answer.trim();
        await writeFile(path.join(this.artifacts(run), "answer.md"), run.answer);
        await this.phase(run, "edit", "done", "Answer saved with its source commit; no repository changes or test passes claimed");
        run.status = "completed";
        await this.store.save();
        return;
      }
      await this.phase(run, "diagnose", "running", "Running configured checks before Aider changes code");
      run.baseline!.startedAt = iso();
      await this.checks(run, "baseline", signal);
      await this.assertBaselineSource(run, signal);
      run.baseline!.completedAt = iso(); await this.saveChecks(run, "baseline");
      const failures = run.baseline!.checks.filter(check => !checkPassed(check));
      await this.phase(run, "diagnose", "done", failures.length ? `${failures.length} of ${run.baseline!.checks.length} baseline command(s) did not pass. Observed output retained; no cause inferred.` : `All ${run.baseline!.checks.length} baseline command(s) passed. No failing baseline observed; continuing with your task.`);
      await this.phase(run, "recall", "running", "Checking engine access, then retrieving memory relevant to the task and observed baseline");
      project.readiness = await checkReadiness(project, run.settings, this.memory, { probeModel: true, probeGraphWrite: true, signal }); await this.store.save();
      if (!project.readiness.ready) throw new Error(project.readiness.items.filter(item => item.status === "action_required").map(item => `${item.name}: ${item.detail}`).join("\n"));
      const memoryWarnings = project.readiness.items.filter(emptyMemoryReadiness);
      let emptyMemory = memoryWarnings.length > 0;
      for (const warning of memoryWarnings) await this.event(run, "recall", warning.detail);
      const observed = failures.map(check => `${check.command.command} ${check.command.args.join(" ")}\n${check.output.slice(-2000)}`).join("\n");
      const tombstones = (this.store.data.tombstones || []).filter(t => t.namespace === project.namespace).map(t => t.uuid);
      try {
        run.facts = emptyMemory ? [] : await retryTransient(() => this.memory.request<Fact[]>("search", project, run.settings, {
          query: `${task.slice(0, 8000)}${observed ? `\nObserved baseline failures:\n${observed.slice(0, 4000)}` : ""}`,
          tombstones,
        }, signal), signal);
      } catch (error) {
        signal.throwIfAborted();
        if (process.env.PATCHRECALL_ALLOW_EMPTY_MEMORY !== "1" || !isTransientFailure(error)) throw error;
        run.facts = []; emptyMemory = true;
        await this.event(run, "recall", `EMPTY MEMORY: search failed transiently after 3 attempts. PATCHRECALL_ALLOW_EMPTY_MEMORY=1 permits continuing without retrieved facts. ${redact((error as Error).message)}`);
      }
      await this.phase(run, "recall", "done", emptyMemory ? "EMPTY MEMORY: continuing without retrieved facts after exhausted transient memory retries (opt-in enabled)" : `${run.facts.length} relevant facts retrieved`);
      await this.cycle(run, signal);
    });
    return run;
    } finally { this.starting = false; }
  }
  private async assertBaselineSource(run: Run, signal: AbortSignal) {
    if (await git(run.worktree, ["rev-parse", "HEAD"], signal) !== run.baseSha || await git(run.worktree, ["diff", "HEAD", "--name-only"], signal)) throw new Error("Setup or baseline checks modified committed source. Baseline evidence is preserved, but coding is blocked to avoid comparing against a changed baseline. Configure checks that do not rewrite tracked files.");
  }
  private async saveChecks(run: Run, kind: "baseline" | "candidate") {
    const checks = kind === "baseline" ? run.baseline!.checks : run.checks;
    const name = kind === "baseline" ? "baseline" : `candidate-checks-${run.attempt}`;
    await writeFile(path.join(this.artifacts(run), `${name}.json`), JSON.stringify(kind === "baseline" ? { baseSha: run.baseSha, runtime: run.validationRuntime || { mode: "host" }, ...run.baseline } : { attempt: run.attempt, baseSha: run.baseSha, checks }, null, 2));
    await this.store.save();
  }
  private async checks(run: Run, kind: "baseline" | "candidate", signal: AbortSignal) {
    const project = this.project(run);
    const executionProject = run.baseline ? { ...project, runtime: run.validationRuntime } : project;
    const commands = run.baseline?.plan || project.checks;
    const results = kind === "baseline" ? run.baseline!.checks : run.checks;
    const commitSha = await git(run.worktree, ["rev-parse", "HEAD"], signal).catch(() => undefined);
    const treeHash = await git(run.worktree, ["rev-parse", "HEAD^{tree}"], signal).catch(() => undefined);
    for (const command of commands) {
      if (signal.aborted) throw new Error("Run cancelled.");
      let check: CheckResult;
      try {
        const result = await executeProject(command, executionProject, run.worktree, { signal, timeoutMs: run.settings.timeoutSeconds * 1000 });
        check = { command: structuredClone(command), code: result.code, output: result.output, at: iso(), commitSha, treeHash };
      } catch (error) {
        const captured = error instanceof CommandExecutionError ? error.result : undefined;
        check = { command: structuredClone(command), code: captured?.code ?? null, output: captured?.output || "", error: redact((error as Error).message), at: iso(), commitSha, treeHash };
      }
      check.observations = checkPassed(check) ? [] : extractObservations(check.output);
      results.push(check);
      const prefix = kind === "baseline" ? "baseline" : `candidate-${run.attempt}`;
      await writeFile(path.join(this.artifacts(run), `${prefix}-check-${results.length}.log`), check.output);
      await this.saveChecks(run, kind);
      await this.event(run, kind === "baseline" ? "diagnose" : "validate", `${kind === "baseline" ? "Baseline" : "Candidate"} check ${results.length}: ${command.command} ${command.args.join(" ")}\n${check.error || `exit ${check.code}`}\nCaptured output saved in ${prefix}-check-${results.length}.log`);
      if (check.error) throw new Error(`${kind === "baseline" ? "Baseline" : "Candidate"} check could not complete: ${check.error}. Captured output is preserved; no check pass is claimed.`);
    }
  }
  launch(run: Run, task: (signal: AbortSignal) => Promise<void>) {
    const controller = new AbortController();
    this.controllers.set(run.id, controller);
    const promise = (async () => {
      try {
        await task(controller.signal);
      } catch (error) {
        if (controller.signal.aborted) {
          run.status = "cancelled";
          run.error = "Stopped by you. Generated changes remain in the worktree.";
        } else {
          run.status = "blocked";
          run.error = redact((error as Error).message);
        }
        const phase = run.phases.find(p => p.status === "running");
        if (phase) {
          phase.status = "failed";
          phase.detail = run.error;
        }
        await this.event(run, phase?.id || "edit", run.error);
        try {
          if (!run.snapshotId && run.worktree) {
            const head = await git(run.worktree, ["rev-parse", "HEAD"]).catch(() => "");
            if (head) run.snapshotId = head;
          }
          await this.journal.capture(run, "diagnostic", undefined, { defer: true });
        } catch (memoryError) {
          run.error += `\nLocal memory journal failed: ${redact((memoryError as Error).message)}`;
          await this.store.save();
        }
      } finally {
        this.controllers.delete(run.id);
        this.activeTasks.delete(run.id);
      }
    })();
    this.activeTasks.set(run.id, promise);
  }
  async edit(run: Run, signal: AbortSignal, feedback?: string) {
    const engine = this.getRepairEngine(run.settings);
    return await engine.repair(run, this.project(run), {
      signal,
      feedback,
      artifactsFolder: this.artifacts(run),
      onOutput: text => { void this.event(run, "edit", text); },
    });
  }
  async cycle(run: Run, signal: AbortSignal, feedback?: string) {
    const project = this.project(run);
    while (run.attempt < run.settings.maxAttempts) {
      run.attempt += 1; run.findings = []; run.checks = [];
      run.reviewedSha = "";
      delete run.reviewError;
      for (const id of ["validate", "review"] as const) Object.assign(run.phases.find(phase => phase.id === id)!, { status: "pending", detail: "Waiting for this attempt" });
      const repairEngine = this.getRepairEngine(run.settings);
      await this.phase(run, "edit", "running", `${repairEngine.name} is working · attempt ${run.attempt} of ${run.settings.maxAttempts}`);
      await this.edit(run, signal, feedback);
      await this.phase(run, "edit", "done", `${repairEngine.name} finished this attempt`);
      const diffFiles = (await this.candidateGit(run, ["diff", "--name-only", run.baseSha, "--", "."], signal).catch(() => ""))
        .split("\n")
        .map(l => l.trim())
        .filter(l => l && !l.startsWith("warning:"));
      const untracked = (await this.candidateGit(run, ["status", "--porcelain"], signal).catch(() => ""))
        .split("\n")
        .map(l => l.trim())
        .filter(line => line.startsWith("?? "))
        .map(line => line.slice(3).trim());
      run.changedFiles = Array.from(new Set([...diffFiles, ...untracked]));
      run.diff = await this.candidateGit(run, ["diff", run.baseSha, "--", "."], signal).catch(() => "");
      run.snapshotId = createHash("sha256")
        .update([run.baseSha, String(run.attempt), run.diff, ...run.changedFiles].join("\n"))
        .digest("hex");
      const currentHead = await git(run.worktree, ["rev-parse", "HEAD"], signal);
      if (run.candidateSha && currentHead !== run.candidateSha) throw new Error("The worktree HEAD changed outside this workflow. Start a new run to avoid reviewing a mismatched candidate.");
      if (!run.candidateSha && currentHead !== run.baseSha) throw new Error("The coding tool created an unexpected commit. Inspect the worktree before continuing.");
      await this.candidateGit(run, ["add", "-A"], signal);
      if (await git(run.worktree, ["diff", "--cached", "--name-only"], signal)) {
        await git(run.worktree, ["-c", "user.name=AutomateCLI", "-c", "user.email=automatecli@localhost", "commit", "-m", `AutomateCLI: ${run.task.replace(/[\r\n]/g, " ").slice(0, 72)}`], signal);
      }
      run.candidateSha = await git(run.worktree, ["rev-parse", "HEAD"], signal);
      run.snapshotId = run.candidateSha;
      run.diff = await git(run.worktree, ["diff", run.baseSha, run.candidateSha, "--", "."], signal);
      run.changedFiles = (await git(run.worktree, ["diff", "--name-only", run.baseSha, run.candidateSha], signal))
        .split("\n")
        .map(l => l.trim())
        .filter(l => l && !l.startsWith("warning:"));
      await writeFile(path.join(this.artifacts(run), "candidate.patch"), run.diff);
      await writeFile(
        path.join(this.artifacts(run), `snapshot-${run.attempt}.json`),
        JSON.stringify({ attempt: run.attempt, snapshotId: run.snapshotId, candidateSha: run.candidateSha, changedFiles: run.changedFiles, at: iso() }, null, 2)
      );
      const preCheckHead = await git(run.worktree, ["rev-parse", "HEAD"], signal);
      await this.phase(run, "validate", "running", "Running this repository's validation commands");
      await this.checks(run, "candidate", signal);
      const postHead = await git(run.worktree, ["rev-parse", "HEAD"], signal);
      const postStatus = await this.candidateGit(run, ["status", "--porcelain"], signal);
      if (postHead !== preCheckHead || postStatus) {
        throw new Error("Validation checks modified the committed candidate tree. Candidate checks must leave working tree clean and HEAD unchanged.");
      }
      const failures = run.checks.filter(check => !checkPassed(check));
      if (failures.length) {
        await this.phase(run, "validate", "failed", `${failures.length} validation command(s) failed`);
        await this.journal.capture(run, "diagnostic", undefined, { signal });
        if (run.attempt >= run.settings.maxAttempts) throw new Error("Validation still fails at the attempt limit. Inspect the checks and preserved worktree.");
        feedback = failures.map(check => `${check.command.command} ${check.command.args.join(" ")}\n${check.output.slice(-12_000)}`).join("\n\n");
        continue;
      }
      await this.phase(run, "validate", "done", `${run.checks.length} validation command(s) passed`);
      if (!run.diff) throw new Error("No code changes were produced. No review or completion was claimed.");
      const reviewEngine = this.getReviewEngine(run.settings);
      await this.phase(run, "review", "running", `${reviewEngine.name} is reviewing ${run.candidateSha.slice(0, 8)}`);
      try {
      const reviewResult = await reviewEngine.review(run, project, {
        signal,
        artifactsFolder: this.artifacts(run),
      });
      run.findings = reviewResult.findings;
      run.reviewedSha = reviewResult.reviewedSha;
      await this.phase(run, "review", "done", `${run.findings.length} review finding(s) · ${run.reviewedSha.slice(0, 8)}`);
      } catch (error) {
        signal.throwIfAborted();
        if (run.settings.reviewPolicy !== "best_effort") throw error;
        if (await git(run.worktree, ["rev-parse", "HEAD"], signal) !== run.candidateSha || await this.candidateGit(run, ["status", "--porcelain"], signal)) throw new Error("The candidate changed during unavailable review. No checked candidate can be retained.");
        run.reviewError = redact((error as Error).message);
        await this.phase(run, "review", "skipped", "UNREVIEWED: hosted review unavailable. Checks passed; no clean review or approved memory is claimed. " + run.reviewError);
      }
      await this.event(run, "remember", "Automatically saving the observed outcome and its verification evidence.");
      await this.journal.capture(run, run.findings.length ? "diagnostic" : "outcome", undefined, { signal });
      if (signal.aborted) throw new Error("Run cancelled.");
      run.status = run.findings.length ? "awaiting_fix" : "awaiting_memory";
      await this.event(run, "remember", run.reviewError ? "UNREVIEWED candidate retained as diagnostics. Finish to keep evidence; accepted conventions require a completed clean review." : run.findings.length ? "Review available. Findings were retained as diagnostic history, not verified solutions." : "Candidate ready. Run details are saved automatically. You may add an accepted convention before finishing.");
      return;
    }
  }
  async action(run: Run, action: "fix" | "remember" | "finish" | "cancel", note?: string) {
    if (action === "cancel") {
      this.controllers.get(run.id)?.abort(); run.status = "cancelled";
      await this.event(run, "edit", "Stopped by you. The worktree is preserved.");
      if (!this.controllers.has(run.id)) await this.journal.capture(run, "diagnostic");
      return;
    }
    if (action === "finish" && run.status === "completed") {
      return;
    }
    if (this.stopping) {
      throw new Error("Application is shutting down. No new operations can be admitted.");
    }
    if (this.busy()) throw new Error("Wait for the current operation to finish.");
    this.starting = true;
    try {
      if (!["awaiting_fix", "awaiting_memory"].includes(run.status)) throw new Error("This run is not waiting for an action.");
      const expectedSha = run.reviewedSha || (run.reviewError ? run.candidateSha : "");
      if (await git(run.worktree, ["rev-parse", "HEAD"]) !== expectedSha || await this.candidateGit(run, ["status", "--porcelain"])) throw new Error("The reviewed worktree changed. Start a fresh run before accepting or repairing it.");
      if (action === "fix") {
        if (run.status !== "awaiting_fix") throw new Error("There are no review findings to repair.");
        if (run.attempt >= run.settings.maxAttempts) throw new Error("Attempt limit reached. Inspect the candidate or finish this run.");
        const feedback = run.findings.map(f => `${f.file}${f.line ? `:${f.line}` : ""} [${f.severity}] ${f.body}`).join("\n\n");
        run.status = "running"; await this.store.save();
        this.launch(run, signal => this.cycle(run, signal, feedback)); return;
      }
      if (action === "finish") {
        run.status = "running"; await this.store.save();
        this.launch(run, async signal => {
          await this.journal.capture(run, run.findings.length ? "diagnostic" : "outcome", undefined, { signal });
          if (signal.aborted) throw new Error("Run cancelled.");
          run.status = "completed"; await this.store.save();
        }); return;
      }
      if (run.reviewError) throw new Error("Hosted review did not complete. Keep this candidate as unreviewed evidence; an approved convention cannot be recorded.");
      if (run.status !== "awaiting_memory") throw new Error("Resolve review findings before recording an accepted outcome.");
      if (!note?.trim()) throw new Error("Write the project convention to accept. Run outcomes are already saved automatically; use Finish run to finish without an extra convention.");
      run.status = "running"; await this.store.save();
      this.launch(run, async signal => {
        await this.phase(run, "remember", "running", "Saving your accepted convention with its verification evidence");
        run.memoryNote = note;
        await this.journal.capture(run, "accepted", note, { signal });
        if (signal.aborted) throw new Error("Run cancelled.");
        run.status = "completed"; await this.store.save();
      });
    } finally {
      this.starting = false;
    }
  }
}
