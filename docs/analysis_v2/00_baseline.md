# AutomateCLI Re-Audit (v2) — Baseline Report (00_baseline.md)

**Audit Date**: 2026-10-22  
**Auditor**: Agent A (Senior Software Architect & Code Auditor)  
**Current Commit**: `cb4dd1a0b94b4e0ca7c1595a251e92a525adf89b`  
**Baseline Tag**: `audit-baseline` (`213c3779311e68c2f9dbc8181447092feb91d5ed`)  
**Repository Branch**: `fix/audit`  
**Execution Environment**: Windows 11 (PowerShell 5.1), Node.js v24.x, Python 3.12 (system) & Python 3.11 (`patchrecall/.engines/graphiti`)

---

## 1. Commit History Since v1 Baseline

A total of 25 commits have landed on branch `fix/audit` since `audit-baseline`:

```text
cb4dd1a feat(eval): add 12 benchmark fixtures, harness, and empirical evaluation report (Gate 5 / F18)
4c2e0d7 fix(engines): correct Aider CLI flags and YAML config, robust env/root resolution for Gate 4
e87f387 feat(engines): extract RepairEngine, ReviewEngine, MemoryEngine adapters, registry, and attribution page
a7a424f fix(store, installer): add single-writer lock, schema validation, atomic backups, and dynamic data root (F08, F15)
a15e8b1 fix(api): implement lightweight state polling and single-run inspection endpoint (F16)
5e23c9f fix(memory): add recall provenance metadata and durable deletion tombstones (F14)
1113c1f fix(process): add process-group termination with escalation, hard deadline, and StringDecoder (F13)
eb17f6b fix(security): document trusted-repo boundary and pass minimal per-engine environments (F09)
c0a47ec fix(readiness): verify actual response content, propagate cancellation, and probe real graph write (F12)
113ebe0 fix(review): implement versioned Greptile 3.6.2 parser contract, commit verification, and fixture (F11)
6167533 fix(toolchain, process): rank manifests above stray scripts, use wrappers, and handle Windows cmd shims (F10)
4f65a1e fix(workflow, server): track active workflow tasks and implement graceful shutdown with deadline (F04)
14b5e5e fix(workflow): reserve run slot before await, validate under reservation, and make finish idempotent (F03)
14be1fe fix(workflow): commit candidate before validation and verify clean tree and unchanged HEAD (F02)
8af541f fix(journal): add reconcile method to MemoryJournal for startup sync (F06 follow-up)
37e3fb6 fix(bridge): pre-create EpisodicNode with stable ID before add_episode (F01)
c4991d4 fix(bridge): implement valid episode creation and replay contract for Graphiti 0.31.1 (F01)
59ecf39 fix(workflow): bind candidate validation to frozen tree and reject mutated source (F02)
af3ea02 fix(workflow): reserve action execution slot synchronously to prevent race conditions (F03)
6faf916 fix(journal): reconcile all journal receipts into run state on startup (F06)
8103a10 fix(journal): isolate corrupt journal records without aborting flush (F05)
647e402 fix(workflow): record changedFiles provenance on failed cycle attempts (F07)
c10db6d fix(review): reject nested failed statuses and extract comments from review payload (F11)
568bf9e fix(projects): prioritize explicit manifests over incidental helper scripts (F10)
3763ed5 test: convert audit reproductions into failing regression test suites (Step 0)
```

---

## 2. File Diff & Stat Against `audit-baseline`

`git diff --stat audit-baseline..HEAD` reflects **95 files changed, 5522 insertions(+), 356 deletions(-)**:

### Added Files (New Surfaces & Evaluation)
1. `patchrecall/server/engines/types.ts`: Interface definitions for `RepairEngine`, `ReviewEngine`, `MemoryEngine`, `EngineAttribution`, `EngineRegistrySettings`.
2. `patchrecall/server/engines/aider.ts`: `AiderRepairEngine` adapter encapsulating isolated config, task/context files, CLI arguments, and environment.
3. `patchrecall/server/engines/greptile.ts`: `GreptileReviewEngine` adapter encapsulating CLI execution, candidate stability verification, and review parsing.
4. `patchrecall/server/engines/graphiti.ts`: `GraphitiMemoryEngine` adapter wrapping Python bridge operations and graph write probing.
5. `patchrecall/server/engines/fixtures.ts`: `FixtureRepairEngine`, `FixtureReviewEngine`, `FixtureMemoryEngine` pluggable test doubles.
6. `patchrecall/server/engines/registry.ts`: `EngineRegistry` implementation with fallback resolution and attribution metadata.
7. `patchrecall/server/engines/index.ts`: Re-export entrypoint for engines module.
8. `patchrecall/SECURITY.md`: Security disclosure covering trusted-repository execution boundaries and host/container boundaries.
9. `patchrecall/tests/engines.test.ts`: Regression tests for engine registry, adapters, and attribution endpoints (300 lines).
10. `patchrecall/tests/store.test.ts`: Regression tests for single-writer locking, atomic backups, and schema corruption recovery (91 lines).
11. `patchrecall/tests/fixtures/greptile-sanitized-3.6.2.json`: Versioned sanitized response fixture for Greptile review parsing contract.
12. `evaluation/harness.mjs`: Automated empirical benchmarking runner across 3 arms (Aider alone, AutomateCLI without memory, AutomateCLI with memory).
13. `evaluation/setup_fixtures.mjs`: Generator for 12 self-contained reproducible bug fixtures with held-out hidden checks.
14. `evaluation/report.md`: Quantitative report of benchmark findings, pass rates, and failure taxonomy.
15. `evaluation/results.json`: Full raw machine-readable trial outputs for 36 benchmark executions.
16. `evaluation/fixtures/fixture-01-off-by-one/` through `fixture-12-event-emitter/`: 60 fixture files (12 packages with `src/`, `test/test.mjs`, `test/hidden.test.mjs`, and `metadata.json`).

### Modified Files (Core Fixes)
1. `patchrecall/server/workflow.ts`: Candidate freezing before validation, tree hash & commit hash logging, action slot reservation, idempotent finish, graceful shutdown deadline, and delegation to engine adapters.
2. `patchrecall/server/store.ts`: Dynamic `dataRoot` resolution, PID lock with stale recovery, schema validation, quarantine of corrupt JSON, rotating atomic backups.
3. `patchrecall/server/memory.ts`: Re-exporting engine types, provenance metadata formatting (`accepted` vs `checked`, commit hash).
4. `patchrecall/server/memory-journal.ts`: Record schema validation, `.quarantine/` isolation, startup reconciliation.
5. `patchrecall/server/process.ts`: Windows `.cmd`/`.bat` shim handling via `cmd.exe /d /s /c`, process-group kill (`taskkill /t /f` and `SIGTERM`/`SIGKILL`), `StringDecoder` chunk boundary handling, deadline escalation.
6. `patchrecall/server/projects.ts`: Root manifest precedence over helper scripts, Maven/Gradle wrapper detection, snapshot-based detection ignoring dirty worktrees.
7. `patchrecall/server/readiness.ts`: Actual response validation, cancellation propagation, real Neo4j graph write probing.
8. `patchrecall/server/review.ts`: Strict Greptile 3.6.2 contract parser rejecting nested failed status and extracting findings from empty arrays.
9. `patchrecall/server/api.ts`: Lightweight state polling endpoint, single-run inspection, `/api/engines` attribution endpoint, engine registry in settings schema.
10. `patchrecall/server/types.ts`: `EngineRegistrySettings`, `commitSha`, `treeHash` in `CheckResult`.
11. `patchrecall/src/components/workspace.tsx`: "Engines & attribution" view, engine adapter selector, upstream author & license cards, third-party notices.
12. `patchrecall/src/app/globals.css`: Attribution card grid, license badges, third-party notices styling.
13. `patchrecall/python/memory_bridge.py`: `EpisodicNode` pre-creation with stable UUID before `add_episode`, Neo4j tombstone insertion on deletion.
14. `docs/analysis/reproduce_runtime_findings.ts`: 28 regression tests covering F02-F16.
15. `docs/analysis/reproduce_graphiti_contract.py`: 4 regression tests for Graphiti 0.31.1 UUID insertion and replay idempotency.

---

## 3. Fresh Test & Build Verification

All commands were executed directly on the current working tree and their raw terminal outputs saved to `docs/analysis_v2/evidence/`.

| Command | Status | Details | Evidence File |
| :--- | :---: | :--- | :--- |
| `npm test` (in `patchrecall`) | **PASS** | 39 tests passed, 0 failed, 0 skipped (duration: 91.3s) | `docs/analysis_v2/evidence/npm_test.txt` |
| `npm run typecheck` | **PASS** | `tsc --noEmit` exited with code 0 (0 errors) | `docs/analysis_v2/evidence/npm_typecheck.txt` |
| `npm run build` | **PASS** | Next.js 16.4.2 production build succeeded in 25.9s (all static pages prerendered) | `docs/analysis_v2/evidence/npm_build.txt` |
| `python -m py_compile memory_bridge.py` | **PASS** | Python bytecode compiled successfully with 0 errors | `docs/analysis_v2/evidence/py_compile.txt` |
| `reproduce_runtime_findings.ts` | **PASS** | 28 tests passed, 0 failed (duration: 62.9s) | `docs/analysis_v2/evidence/reproduce_runtime_findings.txt` |
| `reproduce_graphiti_contract.py` | **PASS** | 4 tests passed, 0 failed (Graphiti 0.31.1 library contract verified) | `docs/analysis_v2/evidence/reproduce_graphiti_contract.txt` |

---

## 4. Fresh Code Inventory (Hand-Written Code)

Excluding lockfiles, `node_modules`, `.engines`, `.next`, `__pycache__`, temporary caches, and generated evaluation result JSONs:

| Category / Directory | Files | Real Line Count | Purpose |
| :--- | :---: | :---: | :--- |
| **`patchrecall/server`** | 14 | 2,059 | Core orchestration, workflow state machine, store, process runner, readiness probes |
| **`patchrecall/server/engines`** | 7 | 525 | Extracted engine adapters (`Aider`, `Greptile`, `Graphiti`, `Fixtures`) & registry |
| **`patchrecall/src` (UI)** | 7 | 766 | Next.js App Router UI, workbench components, dialogs, globals.css |
| **`patchrecall/python`** | 1 | 147 | Python bridge to Graphiti 0.31.1 and Neo4j |
| **`patchrecall/scripts`** | 1 | 74 | Isolated engine setup script (`setup-engines.mjs`) |
| **`patchrecall/tests`** | 7 | 850 | Automated Node test runner suite (39 unit/integration tests) |
| **`evaluation`** | 2 | 920 | Benchmark harness (`harness.mjs`) and fixture builder (`setup_fixtures.mjs`) |
| **`evaluation/fixtures`** | 60 | 644 | 12 evaluation benchmark packages (`src/`, `test/`, `hidden.test.mjs`) |
| **`docs/analysis` (v1 & tests)** | 4 | 1,844 | Reproduction test suites (`reproduce_runtime_findings.ts`, `reproduce_graphiti_contract.py`) |
| **Total Hand-Written Code** | **103** | **7,829** | Active application, test, and evaluation codebase |
