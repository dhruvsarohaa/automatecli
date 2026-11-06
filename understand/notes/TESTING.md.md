# Comprehensive Runbook & Testing Guide (`TESTING.md`)

## Purpose
Official test runbook, procedural reproduction guide, exact benchmark commands, pass criteria, and viva defense reference for AutomateCLI at commit `cb4dd1a0b94b4e0ca7c1595a251e92a525adf89b`.

## Key Logic & Tiers
- **Tier 0 (Sanity)**: Verifies `npm test` (39/39 passing, ~85-95s), `npm run typecheck` (0 errors), `npm run build` (Next.js Turbopack). Includes negative control modifying `boundaries.test.ts` to prove tests catch failures.
- **Tier 1 (Offline Full Workflow)**: Runs headless end-to-end 7-phase repair using `patchrecall/scripts/tier1.ts` and `FixtureRepairEngine`, `FixtureReviewEngine`, `FixtureMemoryEngine`.
- **Tier 2 (Engine Tests)**: Verifies isolated Aider subprocess, Memory Bridge contract (`reproduce_graphiti_contract.py`), Greptile CLI authentication.
- **Tier 3 (Live End-to-End)**: Documents live 2-run recall test on disposable GitHub repositories.
- **Tier 4 (Fault Injection / Break It on Purpose)**: 10 deliberate fault tests: candidate immutability, action race immunity, cancellation/cleanup, crash recovery, Neo4j write-ahead durability, detached HEAD, Host/Origin header protection, corrupt state quarantine, stale lock stealing.
- **Tier 5 (Empirical Evaluation Harness)**: 36 trials across 12 fixtures in 3 conditions via `evaluation/harness.mjs`.
- **Mental Model & Viva Defense Guide**: Detailed answers to 8 tough architectural and scientific questions.

## Dependencies & Dependents
- Consolidates run instructions for all tests and benchmarks.

## Test Coverage
- Self-referential test documentation.
