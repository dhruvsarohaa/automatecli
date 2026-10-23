# Tier 1 Offline Integration Test Script (`patchrecall/scripts/tier1.ts`)

## Purpose
Executes an offline, headless end-to-end integration test verifying the complete 7-phase AutomateCLI workflow cycle against a synthetic buggy repository using deterministic Fixture engines.

## Public API
- `runTier1Workflow(): Promise<{ baselineFailed, candidatePassed, phasesDone, diff, receiptCount }>`: Orchestrates the entire lifecycle:
  1. Initializes temporary git repo with failing test in `index.js`.
  2. Boots `Store` in isolated temp dir and configures `FixtureRepairEngine`, `FixtureReviewEngine`, `FixtureMemoryEngine`.
  3. Registers project with validation check `node test.js`.
  4. Starts task `"Fix addition operator in index.js"`.
  5. Awaits task completion, verifies baseline failure, candidate pass, candidate commit SHA, clean diff.
  6. Dispatches `"remember"` action accepting a convention.
  7. Confirms memory receipt generation and returns metrics.

## Inputs, Outputs, & Side Effects
- Creates and deletes temp directories in `os.tmpdir()`.
- Executes git operations.

## Test Coverage
- Verified directly via `npx tsx scripts/tier1.ts`.
