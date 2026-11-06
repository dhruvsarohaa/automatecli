# patchrecall/server/workflow.ts

## Purpose
The central state machine and orchestrator of AutomateCLI / PatchRecall, coordinating worktree creation, setup, baseline diagnosis, memory recall, repair execution, candidate validation, review gatekeeping, and memory journal synchronization across 7 distinct phases.

## Exports / Public API
- `class Workflow`:
  - `controllers: Map<string, AbortController>`
  - `activeTasks: Map<string, Promise<void>>`
  - `journal: MemoryJournal`
  - `customRepairEngine?: RepairEngine`, `customReviewEngine?: ReviewEngine`
  - `constructor(public store: Store, public memory?: MemoryEngine, repairEngine?: RepairEngine, reviewEngine?: ReviewEngine)`
  - `getRepairEngine(settings?: Settings): RepairEngine`
  - `getReviewEngine(settings?: Settings): ReviewEngine`
  - `get repairEngine: RepairEngine`, `get reviewEngine: ReviewEngine`
  - `async event(run: Run, phase: PhaseId, message: string): Promise<void>`
  - `async phase(run: Run, id: PhaseId, status: Run["phases"][number]["status"], detail: string): Promise<void>`
  - `project(run: Run): Project`
  - `artifacts(run: Run): string`
  - `candidateGit(run: Run, args: string[], signal?: AbortSignal): Promise<string>`
  - `busy(): boolean`: Concurrency guard.
  - `stopAdmitting(): void`
  - `async shutdown(deadlineMs?: number): Promise<void>`
  - `async recoverInterrupted(): Promise<void>`
  - `async create(project: Project, task: string): Promise<Run>`
  - `launch(run: Run, task: (signal: AbortSignal) => Promise<void>): void`
  - `async edit(run: Run, signal: AbortSignal, feedback?: string): Promise<RepairResult>`
  - `async cycle(run: Run, signal: AbortSignal, feedback?: string): Promise<void>`
  - `async action(run: Run, action: "fix" | "remember" | "finish" | "cancel", note?: string): Promise<void>`

## Key Logic
1. **Concurrency Control & Single-Run Limit**:
   - `busy()` checks `stopping || starting || controllers.size > 0`.
   - Prevents race conditions and worktree thrashing by admitting only one active run at a time.
2. **Phase 1: Prepare (`prepare`)**:
   - Captures `baseSha = git rev-parse HEAD^{commit}` from original repo.
   - Detects if original checkout is dirty (`originalDirty: true`); original edits remain untouched.
   - Creates fixed base comparison branch (`patchrecall/base-<id>`) and candidate worktree (`patchrecall/<id>`).
   - Writes `generated-excludes` ignoring `.aider*`, `node_modules/`, `.venv/`, `.env`, build folders.
   - Runs `project.setup` commands; verifies with `assertBaselineSource` that setup did not alter tracked files.
3. **Phase 2: Diagnose (`diagnose`)**:
   - Executes baseline check commands BEFORE coding.
   - Captures logs in `artifacts/baseline-check-<n>.log` and `baseline.json`.
   - Runs `assertBaselineSource`: verifies HEAD equals baseSha and zero diff against HEAD.
   - An honest baseline: if baseline passes, records passing status without inventing errors.
4. **Phase 3: Recall (`recall`)**:
   - Runs `checkReadiness` with live model and graph probes. Halts if readiness is not satisfied.
   - Queries `memory.request("search")` with task and baseline failure observations. Excludes deleted tombstones.
5. **Phase 4: Edit (`edit`)**:
   - Dispatches to active `RepairEngine` (default: `AiderRepairEngine`).
   - Streams terminal output to event log.
   - Audits worktree changes: computes diff against `baseSha`, ensures no unexpected outside commits occurred.
   - Commits changes with user `AutomateCLI <automatecli@localhost>`.
   - Records `candidateSha = git rev-parse HEAD`, writes `candidate.patch` and `snapshot-<attempt>.json`.
6. **Phase 5: Validate (`validate`)**:
   - Runs validation check commands against candidate tree.
   - Invariant check: verifies candidate checks left HEAD and working tree completely unmodified.
   - If checks fail: logs failure excerpt, captures diagnostic journal entry, and loops back to Edit if within `maxAttempts`.
7. **Phase 6: Review (`review`)**:
   - Dispatches candidate commit to `ReviewEngine` (default: `GreptileReviewEngine`).
   - Receives structured `findings` tied to `reviewedSha`.
   - If findings > 0 -> transitions run status to `"awaiting_fix"`.
   - If 0 findings -> transitions run status to `"awaiting_memory"`.
8. **Phase 7: Remember (`remember`)**:
   - Automatic write-ahead journal entry via `journal.capture()`.
   - User actions via `action()`:
     - `"fix"`: feeds findings back into `cycle()` for another repair attempt.
     - `"remember"`: accepts user-defined convention notes into graph memory as `"accepted"` kind.
     - `"finish"`: completes the run.
     - `"cancel"`: aborts active task, preserves worktree for manual inspection.

## Inputs, Outputs, Side Effects
- Inputs: `Project`, task description, user action commands, signals.
- Outputs: `Run` lifecycle objects, diffs, patches.
- Side effects:
  - Filesystem: creates/destroys git worktrees in `.patchrecall/worktrees`, writes artifacts in `.patchrecall/runs`.
  - Process: executes Git commands, toolchains, Docker containers, Aider, Greptile.
  - Network / DB: updates Neo4j/Graphiti memory.

## Dependencies on Other Project Files
- Imports: `Store`, `git`, `redact`, `CommandExecutionError`, `GraphitiMemory`, `MemoryEngine`, `RepairEngine`, `ReviewEngine`, `getDefaultRegistry`, `autoConfigure`, `checkReadiness`, `executeProject`, `MemoryJournal`, `checkPassed`, `extractObservations`, types.
- Depended on by: `patchrecall/server/api.ts`, `patchrecall/server/index.ts`.

## Invariants / Assumptions
- The original repository's uncommitted changes must never be touched or committed.
- Setup and baseline checks must not mutate committed source.
- Candidate checks must leave working tree clean.
- Only verified runs (all checks pass, zero review findings) enter the primary memory namespace; all others are isolated to diagnostics.

## Smells, Bugs, Dead Code, Security Concerns
- Artifacts directory stores logs and patches on disk; these accumulate across runs without automated TTL pruning (retained for user audit).

## Tests Covering It
- `patchrecall/tests/workflow.test.ts` (covers full workflow lifecycle, failure loops, attempt budget, worktree mutation protections, and detached HEAD).
- `patchrecall/tests/boundaries.test.ts`
