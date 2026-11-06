# patchrecall/server/readiness.ts

## Purpose
Pre-flight verification system evaluating repository state, runtime toolchains, verification commands, engine adapters (coding, review, memory), and LLM API connectivity prior to workflow execution.

## Exports / Public API
- `interface CheckReadinessOptions`:
  - `probeModel?: boolean`
  - `probeGraphWrite?: boolean`
  - `signal?: AbortSignal`
- `async function checkReadiness(project: Project, settings: Settings, memory: MemoryEngine, options?: CheckReadinessOptions): Promise<ReadinessReport>`:
  - Executes comprehensive parallel readiness checks across 7 dimensions and compiles a unified `ReadinessReport`.

## Key Logic
1. **Parallel Safe Verification**:
   - Executes all checks concurrently via `Promise.all`.
   - Wraps each check in `safe()` handler to catch exceptions and produce structured `action_required` items with redacted error details.
2. **Seven Verification Dimensions**:
   - **Repository (`"repository"`)**: Verifies `HEAD^{commit}` exists. Warns if worktree is dirty (uncommitted changes will not be included in candidate worktree) or if HEAD is detached.
   - **Toolchain (`"toolchain"`)**: In container mode, tests Docker daemon via `docker info`. In host mode, checks availability of all executables listed in `project.runtime.requirements`.
   - **Validation (`"validation"`)**: Verifies at least 1 check command is configured. Warns that detection alone is not a passing test.
   - **Coding Engine (`"aider"`)**: Delegates to active repair engine's `checkReadiness(settings)`.
   - **Review Engine (`"greptile"`)**: Delegates to active review engine's `checkReadiness(project, settings)`.
   - **Memory (`"memory"`)**: Delegates to `memory.checkReadiness` with optional `probeGraphWrite` testing Neo4j Cypher write access.
   - **Models & Request Access (`"models"`)**: Validates model identifier strings; for Gemini provider, makes live GET requests to Google API to verify model existence and can execute small live `generateContent` and `embedContent` probes (verifying 768 embedding dimensions).
3. **Signal Composition**:
   - Implements `fetchSignal()` combining timeout signals (`AbortSignal.timeout`) with caller cancellation signals.

## Inputs, Outputs, Side Effects
- Inputs: `Project`, `Settings`, `MemoryEngine`, `CheckReadinessOptions`.
- Outputs: `ReadinessReport` (`{ checkedAt, ready, items: ReadinessItem[] }`).
- Side effects:
  - Process: runs `git`, `docker info`, third-party engine CLIs.
  - Network: probes Google Gemini REST endpoints and Neo4j database connections.

## Dependencies on Other Project Files
- Imports: `execute`, `git`, `redact` from `./process`, `findExecutable` from `./projects`, `greptileAccountReady` from `./review`, `MemoryEngine` from `./memory`, `getDefaultRegistry` from `./engines`, `Project`, `ReadinessItem`, `ReadinessReport`, `Settings` from `./types`.
- Depended on by: `patchrecall/server/api.ts`.

## Invariants / Assumptions
- `ready` is true if and only if zero items have status `"action_required"`.
- Token quota or credit card balances cannot be read via readiness check; it only probes reachability.

## Smells, Bugs, Dead Code, Security Concerns
- `googleAccess` currently probes Google Gemini REST endpoint directly; OpenAI and generic compatible endpoints are deferred to engine execution time.

## Tests Covering It
- `patchrecall/tests/diagnostics.test.ts`
- `patchrecall/tests/engines.test.ts`
- `patchrecall/tests/repositories.test.ts`
