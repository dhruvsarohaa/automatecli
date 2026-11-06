# patchrecall/tests/engines.test.ts

## Purpose
Integration and contract test suite verifying the engine registry, pluggable adapter interfaces (`RepairEngine`, `ReviewEngine`, `MemoryEngine`), fixture mocks, workflow injection, and the `/api/engines` attribution endpoint.

## Exports / Public API
- Test suite running under `node:test`.

## Key Logic
1. **EngineRegistry Verification**:
   - Asserts default engines (`aider`, `greptile`, `graphiti`).
   - Asserts fallback to default engines when unknown engine IDs are queried.
   - Validates attribution metadata and third-party notices (Apache 2.0, MIT, SIL Open Font).
2. **Fixture Engine Contracts**:
   - Asserts that `FixtureRepairEngine`, `FixtureReviewEngine`, and `FixtureMemoryEngine` strictly satisfy their TypeScript contracts without external binaries.
   - Verifies memory operations: `"health"`, `"remember"`, `"search"` with tombstones, and `"delete"`.
3. **Workflow Adapter Delegation**:
   - Injects custom `RepairEngine` and `ReviewEngine` into `Workflow`.
   - Asserts `workflow.edit()` and `workflow.reviewEngine.review()` delegate directly to injected adapters.
4. **HTTP API Integration**:
   - Spawns local HTTP server on random port.
   - Tests `GET /api/engines` returns registered engines, attributions, and current configuration.
   - Tests `POST /api/settings` saves `engineRegistry` selections.

## Inputs, Outputs, Side Effects
- Inputs: Mock projects, runs, HTTP requests.
- Outputs: Test assertions.
- Side effects: Creates and cleans up temporary directories in OS temp directory. Spawns ephemeral loopback HTTP server.

## Dependencies on Other Project Files
- Imports: All engine classes and interfaces from `../server/engines`, `Store`, `defaults` from `../server/store`, `Workflow` from `../server/workflow`, `Api` from `../server/api`.

## Invariants / Assumptions
- Registry must allow dynamic runtime registration of new adapters.
- Custom adapters override global settings when passed to Workflow constructor.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- Self-executing via `npm test`.
