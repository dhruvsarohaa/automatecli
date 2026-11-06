# patchrecall/server/types.ts

## Purpose
Core domain types and data contracts for AutomateCLI / PatchRecall, including definitions for commands, engine configuration, projects, runs, workflow phases, memory facts, findings, diagnostics, and persistent store schemas.

## Exports / Public API
- `type Command`: Executable command specification:
  - `{ command: string; args: string[] }`
- `type EngineRegistrySettings`:
  - `{ repair?: string; review?: string; memory?: string }`
- `type Settings`: System-wide and execution configuration:
  - `aider: Command`, `greptile: Command`, `python: Command`
  - `model: string`
  - `memoryProvider: "gemini" | "openai" | "compatible"`
  - `memoryModel: string`, `embeddingModel: string`, `rerankerModel: string`
  - `memoryBaseUrl: string`, `embeddingBaseUrl: string`
  - `maxAttempts: number`, `timeoutSeconds: number`
  - `engineRegistry?: EngineRegistrySettings`
- `type Project`: Registered repository or project:
  - `id: string`, `name: string`, `path: string`, `namespace: string`
  - `baseBranch: string`, `language: string`, `setup: Command[]`, `checks: Command[]`, `createdAt: string`
  - `sourceUrl?: string`, `managed?: boolean`, `autoConfigure?: boolean`
  - `runtime?: { mode: "host" | "container"; image?: string; toolchain: string; requirements: string[]; notes: string[] }`
  - `readiness?: ReadinessReport`
- `type ReadinessItem`: Individual toolchain or dependency readiness state:
  - `{ id: string; name: string; status: "ready" | "warning" | "action_required"; detail: string; action?: string; url?: string }`
- `type ReadinessReport`: Overall repository readiness evaluation:
  - `{ checkedAt: string; ready: boolean; items: ReadinessItem[] }`
- `type MemoryReceipt`: Write-ahead journal entry for memory synchronization:
  - `{ id: string; kind: "outcome" | "accepted" | "diagnostic"; status: "pending" | "synced"; createdAt: string; attempts: number; episodeId?: string; error?: string; nextRetryAt?: string }`
- `type PhaseId`: Valid workflow phase identifiers:
  - `"prepare" | "diagnose" | "recall" | "edit" | "validate" | "review" | "remember"`
- `type Phase`: Status and details of a single workflow phase:
  - `{ id: PhaseId; status: "pending" | "running" | "done" | "failed" | "skipped"; detail: string }`
- `type Fact`: Memory graph knowledge item:
  - `{ uuid: string; fact: string; source: string[]; validAt?: string; invalidAt?: string; kind?: "accepted" | "checked" | "diagnostic"; commitSha?: string; acceptance?: "explicit_user_acceptance" | "automatic_candidate_check" }`
- `type FactTombstone`: Tombstone record for deleted memory facts:
  - `{ uuid: string; namespace: string; deletedAt: string }`
- `type Finding`: Code review finding emitted by a review engine:
  - `{ id: string; file: string; line?: number; severity: string; body: string }`
- `type DiagnosticObservation`: Parsed diagnostic message from validation check output:
  - `{ message: string; file?: string; line?: number; column?: number; outputLine: number; sourceText: string }`
- `type CheckResult`: Execution outcome of a verification command:
  - `{ command: Command; code: number | null; output: string; at: string; error?: string; observations?: DiagnosticObservation[]; commitSha?: string; treeHash?: string }`
- `type RunStatus`: Lifecycle status for a workflow execution:
  - `"running" | "awaiting_fix" | "awaiting_memory" | "completed" | "blocked" | "failed" | "cancelled"`
- `type Run`: Full lifecycle record of a repair/verification run:
  - `id: string`, `projectId: string`, `projectName: string`, `task: string`, `createdAt: string`, `updatedAt: string`
  - `status: RunStatus`, `phases: Phase[]`, `attempt: number`, `branch: string`, `worktree: string`
  - `baseSha: string`, `candidateSha: string`, `reviewedSha: string`, `settings: Settings`
  - `facts: Fact[]`, `findings: Finding[]`, `checks: CheckResult[]`, `diff: string`, `changedFiles: string[]`
  - `events: { at: string; phase: PhaseId; message: string }[]`, `error?: string`, `memoryNote?: string`
  - `comparisonBranch?: string`, `originalDirty?: boolean`, `memoryReceipts?: MemoryReceipt[]`
  - `baseline?: { startedAt: string; completedAt?: string; checks: CheckResult[]; plan: Command[] }`
  - `validationRuntime?: Project["runtime"]`, `snapshotId?: string`
- `type StoreData`: Top-level JSON persistence structure:
  - `{ settings: Settings; projects: Project[]; runs: Run[]; tombstones?: FactTombstone[] }`
- `type EngineStatus`: Engine health indicator:
  - `{ id: string; name: string; ready: boolean; detail: string }`

## Key Logic
- Represents the complete state graph of the AutomateCLI system.
- `PhaseId` models the 7 sequential phases of repair workflow execution:
  `prepare -> diagnose -> recall -> edit -> validate -> review -> remember`.
- `Run` preserves full provenance: `baseSha` (starting point), `candidateSha` (code produced by repair), `reviewedSha` (exact commit reviewed by review engine).
- Memory facts are categorized into `accepted` (explicit user approval), `checked` (passed validation), and `diagnostic` (baseline failure observations).
- Write-ahead durability is modeled by `MemoryReceipt` (`pending` vs `synced`).

## Inputs, Outputs, Side Effects
- TypeScript type definitions. No runtime I/O or state modification.

## Dependencies on Other Project Files
- Self-contained base types module.
- Depended on by virtually all server modules: `store.ts`, `workflow.ts`, `process.ts`, `api.ts`, `diagnostics.ts`, `memory.ts`, `memory-journal.ts`, `projects.ts`, `readiness.ts`, `review.ts`, `engines/types.ts`.

## Invariants / Assumptions
- Store must always contain `settings`, `projects`, and `runs` collections.
- `Run.phases` contains exactly 7 phases with status transitions tracked sequentially.
- `CheckResult.commitSha` and `treeHash` ensure checks cannot be forged or carried across mutations.

## Smells, Bugs, Dead Code, Security Concerns
- `Settings.timeoutSeconds` has a default, but individual commands may use hardcoded process limits or timeouts if not threaded through consistently.
- `Fact.acceptance` distinguishes explicit user approval from automatic candidate checks; if unhandled, untested facts could leak into trusted namespaces.

## Tests Covering It
- `patchrecall/tests/store.test.ts`
- `patchrecall/tests/workflow.test.ts`
- `patchrecall/tests/boundaries.test.ts`
- `patchrecall/tests/diagnostics.test.ts`
