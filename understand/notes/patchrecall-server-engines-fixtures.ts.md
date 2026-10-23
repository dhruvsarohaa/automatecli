# patchrecall/server/engines/fixtures.ts

## Purpose
Provides in-memory, deterministic mock implementations of `RepairEngine`, `ReviewEngine`, and `MemoryEngine` for isolated unit testing, end-to-end integration testing, and offline evaluation harnesses without external dependencies.

## Exports / Public API
- `class FixtureRepairEngine implements RepairEngine`:
  - `readonly id: string = "fixture"`
  - `readonly name: string = "Fixture Repair"`
  - `constructor(public handler?: (run: Run, project: Project, options?: RepairOptions) => Promise<RepairResult>)`
  - `async repair(run: Run, project: Project, options?: RepairOptions): Promise<RepairResult>`
  - `async checkReadiness(): Promise<{ ready: boolean; detail: string }>`
- `class FixtureReviewEngine implements ReviewEngine`:
  - `readonly id: string = "fixture"`
  - `readonly name: string = "Fixture Review"`
  - `constructor(public handler?: (run: Run, project: Project, options?: ReviewOptions) => Promise<ReviewResult>)`
  - `async review(run: Run, project: Project, options?: ReviewOptions): Promise<ReviewResult>`
  - `async checkReadiness(): Promise<ReadinessItem>`
- `class FixtureMemoryEngine implements MemoryEngine`:
  - `readonly id: string = "fixture"`
  - `readonly name: string = "Fixture Memory"`
  - `constructor(public memoryStore: Map<string, unknown[]> = new Map())`
  - `async request<T>(operation: string, project: Project | null, settings: Settings, payload?: Record<string, unknown>): Promise<T>`
  - `async checkReadiness(): Promise<{ ready: boolean; detail: string }>`

## Key Logic
1. **FixtureRepairEngine**:
   - Executes custom handler if provided; otherwise returns mock exit code 0 and successful repair text.
2. **FixtureReviewEngine**:
   - Executes custom handler if provided; otherwise returns zero findings against `run.candidateSha` with contractVersion `"3.6.2"`.
3. **FixtureMemoryEngine**:
   - Stores memory in an in-memory `Map<namespace, item[]>`.
   - Supports `"health"` (ready status), `"search"` (filters tombstones), `"remember"` (stores fact with episodeId), and `"delete"` (removes fact by UUID).

## Inputs, Outputs, Side Effects
- Inputs: `Run`, `Project`, `Settings`, options.
- Outputs: In-memory typed result structures.
- Side effects: Modifies internal `memoryStore` Map in memory. No network or subprocess calls.

## Dependencies on Other Project Files
- Imports: Types from `../types` and `./types`.
- Depended on by: `patchrecall/tests/engines.test.ts`, `patchrecall/tests/workflow.test.ts`, `patchrecall/server/engines/registry.ts`.

## Invariants / Assumptions
- Fixtures must satisfy the exact engine contracts defined in `patchrecall/server/engines/types.ts`.

## Smells, Bugs, Dead Code, Security Concerns
- Safe for testing only; should not be enabled in production environments unless explicitly chosen in settings.

## Tests Covering It
- `patchrecall/tests/engines.test.ts`
- `patchrecall/tests/workflow.test.ts`
