# patchrecall/server/engines/types.ts

## Purpose
Defines the core engine contracts and adapter interfaces for the three modular engine roles in AutomateCLI / PatchRecall: Repair (`RepairEngine`), Review (`ReviewEngine`), and Memory (`MemoryEngine`), as well as attribution metadata and engine registry settings.

## Exports / Public API
- `interface RepairOptions`: Optional configurations passed to repair engines:
  - `signal?: AbortSignal`
  - `feedback?: string`
  - `artifactsFolder?: string`
  - `onOutput?: (text: string) => void`
- `interface RepairResult`: Output from a repair engine execution:
  - `code: number`
  - `output: string`
  - `stdout?: string`
  - `logPath?: string`
- `interface RepairEngine`: Contract for repair adapters:
  - `readonly id: string`
  - `readonly name: string`
  - `repair(run: Run, project: Project, options?: RepairOptions): Promise<RepairResult>`
  - `checkReadiness?(settings: Settings, signal?: AbortSignal): Promise<{ ready: boolean; detail: string }>`
- `interface ReviewOptions`:
  - `signal?: AbortSignal`
  - `artifactsFolder?: string`
- `interface ReviewResult`: Output from a review engine evaluation:
  - `findings: Finding[]`
  - `raw: unknown`
  - `reviewedSha: string`
  - `contractVersion?: string`
  - `stdout?: string`
  - `output?: string`
- `interface ReviewEngine`: Contract for review adapters:
  - `readonly id: string`
  - `readonly name: string`
  - `review(run: Run, project: Project, options?: ReviewOptions): Promise<ReviewResult>`
  - `checkReadiness?(project: Project, settings: Settings, signal?: AbortSignal): Promise<ReadinessItem>`
- `interface MemoryEngine`: Contract for memory graph adapters:
  - `readonly id?: string`
  - `readonly name?: string`
  - `request<T>(operation: string, project: Project | null, settings: Settings, payload?: Record<string, unknown>, signal?: AbortSignal): Promise<T>`
  - `checkReadiness?(settings: Settings, options?: { probeWrite?: boolean; signal?: AbortSignal }): Promise<{ ready: boolean; detail: string }>`
- `interface EngineAttribution`: Engine licensing and attribution record:
  - `id: string`, `role: "repair" | "review" | "memory"`, `name: string`, `adapter: string`, `authors: string`, `license: string`, `url: string`, `description: string`, `notice: string`
- `interface EngineRegistrySettings`:
  - `repair?: string`, `review?: string`, `memory?: string`

## Key Logic
- Defines strict typing separation between the workflow state machine and engine implementations.
- Every engine role has a distinct execution method (`repair`, `review`, `request`) and an optional readiness check method (`checkReadiness`).
- `ReviewResult` forces inclusion of `reviewedSha` so the workflow can verify worktree state immutability before accepting review findings.

## Inputs, Outputs, Side Effects
- Pure TypeScript type declarations.
- No runtime side effects or disk/network I/O.

## Dependencies on Other Project Files
- Imports: `Command`, `Finding`, `Project`, `ReadinessItem`, `Run`, `Settings` from `../types`.
- Depended on by:
  - `patchrecall/server/engines/aider.ts`
  - `patchrecall/server/engines/greptile.ts`
  - `patchrecall/server/engines/graphiti.ts`
  - `patchrecall/server/engines/fixtures.ts`
  - `patchrecall/server/engines/registry.ts`
  - `patchrecall/server/engines/index.ts`
  - `patchrecall/server/workflow.ts`
  - `patchrecall/server/memory.ts`

## Invariants / Assumptions
- Any repair engine implementation must return an exit code and captured output.
- Any review engine must tie findings to a specific Git commit SHA (`reviewedSha`).
- Adapters must support graceful cancellation via `AbortSignal`.

## Smells, Bugs, Dead Code, Security Concerns
- `MemoryEngine.request` payload uses `Record<string, unknown>`, and return is generic `T` without runtime validation at the interface level; callers must validate payloads.

## Tests Covering It
- `patchrecall/tests/engines.test.ts` (explicitly tests contracts for all engine interfaces).
- `patchrecall/tests/workflow.test.ts`
