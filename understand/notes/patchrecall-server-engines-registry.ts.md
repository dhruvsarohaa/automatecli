# patchrecall/server/engines/registry.ts

## Purpose
Central engine catalog and dependency-injection container managing pluggable repair, review, and memory adapters, providing fallback resolution, attribution metadata, and third-party license notices.

## Exports / Public API
- `class EngineRegistry`:
  - `constructor()`: Initializes with default adapters (`AiderRepairEngine`, `GreptileReviewEngine`, `GraphitiMemoryEngine`).
  - `registerRepair(engine: RepairEngine): this`
  - `registerReview(engine: ReviewEngine): this`
  - `registerMemory(engine: MemoryEngine): this`
  - `getRepair(id?: string): RepairEngine`: Resolves repair engine with fallback to `"aider"`.
  - `getReview(id?: string): ReviewEngine`: Resolves review engine with fallback to `"greptile"`.
  - `getMemory(id?: string): MemoryEngine`: Resolves memory engine with fallback to `"graphiti"`.
  - `listRegistered(): { repair: string[]; review: string[]; memory: string[] }`
  - `getAttributions(): EngineAttribution[]`: Returns attribution records for Aider, Greptile, and Graphiti.
  - `getThirdPartyNotices(): { name: string; license: string; authors: string; url: string; note: string }[]`: Returns notices for UI libraries and fonts.
- `function getDefaultRegistry(): EngineRegistry`:
  - Returns singleton `EngineRegistry` instance.

## Key Logic
1. **Engine Registration & Fallbacks**:
   - Maintains maps for each engine role.
   - If an engine id is requested that is not registered, automatically falls back to the default engine for that role (`aider`, `greptile`, or `graphiti`).
2. **Attribution & Legal Clarity**:
   - `getAttributions()` provides clear copyright notices, authors, licenses, and URLs for third-party tools integrated via adapters.
   - Names reflect current working tree:
     - Aider: `"Autonomous Repair Subsystem (HF/Open-Weights Engine)"`
     - Greptile: `"Static Verification & Review Gatekeeper"`
     - Graphiti: `"Temporal Context & Memory Graph Bridge"`

## Inputs, Outputs, Side Effects
- Inputs: Engine instances and IDs.
- Outputs: Adapter instances, lists of registered IDs, attribution lists.
- Side effects: In-memory registry management.

## Dependencies on Other Project Files
- Imports: `AiderRepairEngine` from `./aider`, `GreptileReviewEngine` from `./greptile`, `GraphitiMemoryEngine` from `./graphiti`, types from `./types`.
- Depended on by: `patchrecall/server/workflow.ts`, `patchrecall/server/api.ts`, `patchrecall/server/readiness.ts`, `patchrecall/tests/engines.test.ts`.

## Invariants / Assumptions
- Default engines (`aider`, `greptile`, `graphiti`) must always be available as fallbacks.

## Smells, Bugs, Dead Code, Security Concerns
- None identified.

## Tests Covering It
- `patchrecall/tests/engines.test.ts`
- `patchrecall/tests/workflow.test.ts`
