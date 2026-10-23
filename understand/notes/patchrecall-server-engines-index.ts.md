# patchrecall/server/engines/index.ts

## Purpose
Barrel module aggregating and re-exporting all engine interfaces, adapters (Aider, Greptile, Graphiti), fixture implementations, and the engine registry.

## Exports / Public API
- `export * from "./types"`
- `export * from "./aider"`
- `export * from "./greptile"`
- `export * from "./graphiti"`
- `export * from "./fixtures"`
- `export * from "./registry"`

## Key Logic
- Central entry point for external modules consuming engine subsystems.

## Inputs, Outputs, Side Effects
- Pure module re-exports. No side effects.

## Dependencies on Other Project Files
- Re-exports: `types.ts`, `aider.ts`, `greptile.ts`, `graphiti.ts`, `fixtures.ts`, `registry.ts`.
- Depended on by: `patchrecall/server/workflow.ts`, `patchrecall/server/api.ts`, tests.

## Invariants / Assumptions
- Maintains consistent namespace for all engine abstractions.

## Smells, Bugs, Dead Code, Security Concerns
- None identified.

## Tests Covering It
- `patchrecall/tests/engines.test.ts`
- `patchrecall/tests/workflow.test.ts`
