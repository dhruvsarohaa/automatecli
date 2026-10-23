# patchrecall/server/engines/graphiti.ts

## Purpose
Adapter wrapping the Graphiti temporal knowledge graph engine (via `python/memory_bridge.py`) as an implementation of `MemoryEngine`, managing subprocess communication over stdin/stdout, JSON message framing, and Neo4j connectivity readiness checks.

## Exports / Public API
- `class GraphitiMemoryEngine implements MemoryEngine`:
  - `readonly id: string = "graphiti"`
  - `readonly name: string = "Temporal Context & Memory Graph Bridge"`
  - `async request<T>(operation: string, project: Project | null, settings: Settings, payload?: Record<string, unknown>, signal?: AbortSignal): Promise<T>`
  - `async checkReadiness(settings: Settings, options?: { probeWrite?: boolean; signal?: AbortSignal }): Promise<{ ready: boolean; detail: string }>`

## Key Logic
1. **Subprocess Dispatch**:
   - Executes Python binary defined in `settings.python` against `<root>/python/memory_bridge.py`.
   - Passes strictly scoped environment `memoryEnvironment(settings)` with `inheritEnv: false`.
   - Sends operation payload over stdin.
   - Sets timeout to 20s for health checks, or `settings.timeoutSeconds * 1000` for memory ingestion/search.
2. **Robust Message Framing**:
   - Scans process stdout lines in reverse to find the last occurrence of `PATCHRECALL_RESULT=`.
   - Decodes JSON payload; checks `response.ok` and process exit code.
   - Throws descriptive error if line is missing or `response.ok` is false.
3. **Readiness Probe**:
   - Dispatches `"health"` operation with optional `probeWrite` testing live Neo4j write permissions.

## Inputs, Outputs, Side Effects
- Inputs: `operation`, `Project`, `Settings`, arbitrary payload, `AbortSignal`.
- Outputs: Generic response data `T`.
- Side effects: Spawns Python subprocess, communicates over stdin/stdout, queries/updates Neo4j graph.

## Dependencies on Other Project Files
- Imports: `execute` from `../process`, `memoryEnvironment` from `../env`, `root` from `../store`, types.
- Depended on by: `patchrecall/server/memory.ts`, `patchrecall/server/engines/registry.ts`, `patchrecall/server/engines/index.ts`.

## Invariants / Assumptions
- Output lines on stdout from the bridge must begin with `PATCHRECALL_RESULT=`.
- Telemetry is explicitly disabled via `memoryEnvironment()`.

## Smells, Bugs, Dead Code, Security Concerns
- generic return `T` relies on caller type assertion without runtime schema validation.

## Tests Covering It
- `patchrecall/tests/engines.test.ts`
- `patchrecall/tests/workflow.test.ts`
- Evaluation script: `docs/analysis/reproduce_graphiti_contract.py`
