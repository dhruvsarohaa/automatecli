# patchrecall/tests/workflow.test.ts

## Purpose
Comprehensive integration and end-to-end test suite exercising the complete workflow state machine, real Git worktree management, multi-attempt failure loops, review repair cycles, memory journal durability, crash recovery, concurrency boundaries, and before/after baseline diagnostic guarantees.

## Exports / Public API
- Test suite running under `node:test`.
- Helper class: `FixtureMemory implements MemoryEngine`.
- Test fixture factory: `async function fixture(review = "clean", maxAttempts = 3)`.
- Settling helper: `async function settled(workflow: Workflow, run: Run)`.

## Key Logic
1. **Full Workflow Lifecycle**:
   - Initializes real temporary Git repository with remote and committed files.
   - Runs `workflow.create()`, executes through `prepare`, `diagnose`, `recall`, `edit`, `validate`, `review`.
   - Tests `"fix"` action feeding findings back to repair engine for attempt 2.
   - Tests `"remember"` action committing accepted convention note with verification SHA into Graphiti memory.
2. **Validation Feedback Loops & Budget Ceilings**:
   - Asserts compiler failure feeds failure excerpt back into Aider for retry attempt.
   - Asserts workflow stops and transitions to `"blocked"` when attempt counter reaches `maxAttempts`.
3. **Safety & Immutability Invariants**:
   - **Worktree Tamper Resistance**: Mutating worktree files after review triggers rejection on `"remember"`.
   - **Dirty Checkout Preservation**: Existing uncommitted edits in parent repository remain untouched; worktree is branched strictly from committed HEAD.
   - **Detached HEAD Support**: Verifies detached HEAD repositories create named comparison branches (`patchrecall/base-<id>`) without touching checkout.
   - **Baseline Immutability**: Baseline checks that rewrite tracked files block coding immediately and record output honestly.
   - **Concurrency Guard**: Simultaneous `workflow.create()` requests reject duplicate submissions with HTTP/workflow busy errors.
4. **Resilient Memory & Offline Journal**:
   - Simulates Graphiti failure during `remember`; verifies write-ahead journal captures pending receipt on disk.
   - Simulates application restart; runs `journal.flush(true)` to prove pending receipts replay successfully when service recovers.
   - Verifies failed check runs write strictly to `${namespace}__diagnostics` with `"unverified_diagnostic_history"`.
5. **Crash Recovery (`recoverInterrupted`)**:
   - Simulates application shutdown while run is in `status: "running"`; asserts store load resets status to `"blocked"` and captures diagnostic journal entry without changing repository namespace or worktree paths.
6. **Passing Baseline Handling**:
   - Verifies that when all baseline checks pass (e.g. for a new feature request), the system records passing baseline honestly and prompts coding engine: `"No failing baseline was observed"`.

## Inputs, Outputs, Side Effects
- Inputs: Real temporary Git repos initialized in OS temp dir.
- Outputs: Test assertions.
- Side effects: Spawns real Git commands, creates/destroys worktrees, writes disk artifacts.

## Dependencies on Other Project Files
- Imports: `Store`, `defaults` from `../server/store`, `Workflow` from `../server/workflow`, `git` from `../server/process`, `inspectProject` from `../server/projects`, `MemoryEngine` from `../server/memory`, `Run` from `../server/types`, `Api` from `../server/api`.
- Fixture CLI: `patchrecall/tests/fixture-engine.mjs`.

## Invariants / Assumptions
- All real Git operations in the tests must run non-destructively in temporary test directories.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- Self-executing via `npm test`.
