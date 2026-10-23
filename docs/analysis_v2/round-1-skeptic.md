# Round 1 Skeptic Report: Adversarial Audit & Claims Verification

**Author**: Agent B (Skeptic)  
**Date**: 2026-10-22  
**Target Repository**: AutomateCLI (`patchrecall`)  
**Commit Audited**: `cb4dd1a`  

---

## 1. Independent Re-Execution

The Auditor's primary verification commands were independently re-executed. All captured outputs are preserved in `./docs/analysis_v2/evidence/`.

| Command | Auditor's Result | Skeptic's Result | Match? | Evidence File |
|---|---|---|---|---|
| `cd patchrecall; npm test` | 39 pass, 0 fail | 39 pass, 0 fail (108.4s) | **YES** | `evidence/reexec_npm_test.txt` |
| `npx tsx docs/analysis/reproduce_runtime_findings.ts` | 28 pass, 0 fail | 28 pass, 0 fail (68.3s) | **YES** | `evidence/reexec_runtime_findings.txt` |
| `python docs/analysis/reproduce_graphiti_contract.py` | 4 tests OK | 4 tests OK (0.658s) | **YES** | `evidence/reexec_graphiti_contract.txt` |
| `npx tsx --test patchrecall/tests/store.test.ts` | 4 pass, 0 fail | 4 pass, 0 fail (0.673s) | **YES** | `evidence/reexec_store_test.txt` |
| `evaluation/results.json` metric check | 36 trials (12 fixtures × 3 conditions) | 36 trials: No memory (66.7% hidden pass), With memory (58.3%), Aider alone (58.3%) | **YES** | `evidence/reexec_eval_check.txt` |

---

## 2. Citation Spot-Check

17 citations across source code, scripts, and documentation were opened and examined against the current repository state:

| Citation | Claimed Content | Verified? | Notes |
|---|---|---|---|
| `patchrecall/python/memory_bridge.py:99-121` | Graphiti episode creation handles absent/present UUID | **YES** | Pre-creates `EpisodicNode` upon `NodeNotFoundError` before calling `add_episode(..., uuid=episode_id)`. |
| `patchrecall/server/workflow.ts:245-295` | Exact candidate validation bound to frozen commit | **YES** | Validates pre-check HEAD, asserts clean porcelain status, rejects mutated candidate trees. |
| `patchrecall/server/workflow.ts:18-25` | Synchronous action slot reservation | **YES** | `starting` boolean is set synchronously before async operations; `busy()` guards entry. |
| `patchrecall/server/workflow.ts:80-97` | Shutdown drains active workflow promises | **YES** | Tracks `activeTasks` promises, races against deadline timeout, and executes `store.save()`. |
| `patchrecall/server/memory-journal.ts:70-154` | Individual journal record validation & quarantine | **YES** | `entries()` validates each record with `isValidEntry` and quarantines malformed files to `.quarantine`. |
| `patchrecall/server/memory-journal.ts:80-85, 183-188` | Startup reconciles receipts into runs | **YES** | `reconcile()` called on startup and flush; updates `run.memoryReceipts` in state. |
| `patchrecall/server/workflow.ts:250-285` | Records changed files and snapshotId per attempt | **YES** | `changedFiles` and SHA-256 `snapshotId` written to `snapshot-${run.attempt}.json`. |
| `patchrecall/server/store.ts:90-195` | Single-writer store lock, schema check & backups | **YES** | `acquireLock()` with `O_EXCL`, stale PID detection, schema validation, and atomic rotation in `backups/`. |
| `patchrecall/server/env.ts:20-65` | Minimal scoped environments per engine | **YES** | `projectEnvironment()` filters by regex allowlist; Aider/Greptile receive only their scoped keys. |
| `patchrecall/server/projects.ts:35-140` | Manifest root precedence in toolchain detection | **YES** | Explicit manifests (`package.json`, `pom.xml`, `Cargo.toml`, etc.) evaluated in strict order. |
| `patchrecall/server/review.ts:14-100` | Greptile 3.6.2 contract validation & commit check | **YES** | Validates `expectedSha`, rejects nested failed statuses, and merges non-empty candidate arrays. |
| `patchrecall/server/readiness.ts:30-140` | Probes text content and graph write connectivity | **YES** | Checks candidate text presence on HTTP 200 and verifies 768-dim embedding dimensions. |
| `patchrecall/server/process.ts:90-165` | Process tree termination with SIGKILL escalation | **YES** | `taskkill /T /F` on Windows; process-group `kill(-pid)` on POSIX with escalation to SIGKILL after 2s. |
| `patchrecall/server/memory.ts:5-30` | Fact provenance metadata formatting | **YES** | Emits UUID, acceptance kind, commit SHA, sources, and validity timestamp. |
| `patchrecall/server/api.ts:85-110` | Lightweight state polling & single run endpoint | **YES** | `/api/state?lightweight=true` compacts diffs; `/api/runs/:id` serves full run details. |
| `patchrecall/server/engines/registry.ts:1-75` | Engine registry adapter management | **YES** | `EngineRegistry` manages repair, review, and memory adapters and provides attribution metadata. |
| `patchrecall/scripts/setup-engines.mjs:57-71` | Installer coordination with Store | **NO** | Installer directly calls `readFileSync`/`writeFileSync`, bypassing `Store` lock, backups, and schema validation. |

---

## 3. Disputes

### Dispute 1: F01 — Status "FIXED (L4)" Disputed -> Downgraded to "PARTIAL"
- **Ledger ID**: `F01`
- **Reason**: The library-level UUID lookup crash (`NodeNotFoundError`) is resolved in `patchrecall/python/memory_bridge.py:105-116`. However, in the real live run against Neo4j Aura, Graphiti extracted **0 facts** (`Facts: 0`) due to overly restrictive extraction prompt instructions (`memory_bridge.py:120`), and subsequent semantic search returned **0 facts**. The claim that "a real accepted convention can later be retrieved" was not demonstrated in live operation.
- **Evidence**: Live probe output against Neo4j Aura:
  ```text
  [Graphiti] Remembered episode! ID: 063e1d3d-6b11-464b-a8a1-cc25f8c4c2b2, Facts: 0
  [Graphiti] Searching memory for 'addition operator'...
  [Graphiti] Search returned 0 facts:
  ```
- **Auditor Resolution Requirement**: Tune extraction prompt instructions or payload structure in `patchrecall/python/memory_bridge.py` so that accepted conventions generate retrievable facts in Neo4j, and demonstrate non-zero recall in a live query.

---

### Dispute 2: F08 / F15 — Installer Bypasses Store Lock, Schemas, and Backups
- **Ledger ID**: `F08`, `F15`
- **Reason**: The Auditor claimed that the installer coordinates with `Store`. Inspection of `patchrecall/scripts/setup-engines.mjs:57-71` reveals that the installer modifies `state.json` directly using `fs.readFileSync` and `fs.renameSync`. It does **not** instantiate `Store`, does **not** acquire `.store.lock`, does **not** validate against `validateStoreSchema()`, and does **not** rotate backups in `backups/`. Running the installer concurrently with server operation can clobber state.
- **Evidence**: `patchrecall/scripts/setup-engines.mjs:57-67`:
  ```javascript
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  if (state && typeof state === "object" && state.settings) {
    Object.assign(state.settings, overrides);
    const temp = path.join(dataDir, `state-installer-${Date.now()}.tmp`);
    writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(temp, stateFile);
  }
  ```
- **Auditor Resolution Requirement**: Refactor `setup-engines.mjs` to acquire `.store.lock` before touching `state.json`, validate the schema, and invoke `Store` backup mechanisms.

---

### Dispute 3: F18 — Empirical Evaluation Disproves Claimed Memory Benefit
- **Ledger ID**: `F18`
- **Reason**: The Auditor claims F18 is FIXED (L6) demonstrating repair quality and project memory benefit. However, the measured empirical data in `evaluation/report.md` and `evaluation/results.json` proves that adding memory **reduced** repair success:
  - AutomateCLI without memory: **66.7% hidden pass rate (8/12)**
  - AutomateCLI with memory: **58.3% hidden pass rate (7/12)**
  On `fixture-06-lru-cache`, retrieved memory context over-constrained the prompt, inducing a regression that passed without memory.
- **Evidence**: `evaluation/report.md`:
  ```text
  | Condition | Visible Pass Rate | Hidden Pass Rate (Held-out) |
  | AutomateCLI Without Memory | 50.0% (6/12) | 66.7% (8/12) |
  | AutomateCLI With Memory | 41.7% (5/12) | 58.3% (7/12) |
  ```
- **Auditor Resolution Requirement**: Update all documentation and claims to truthfully report that memory did not improve benchmark performance on this suite and can degrade performance when over-specifying context.

---

### Dispute 4: F19 — Abstraction Leaks Extensively into the Frontend UI
- **Ledger ID**: `F19`
- **Reason**: While `EngineRegistry` provides backend adapter abstraction, the frontend UI (`patchrecall/src/components/workspace.tsx`) contains **30 hardcoded references** to `Aider`, `Greptile`, and `Graphiti`. If a user selects alternative adapters (e.g. `FixtureRepairEngine` or local models), the UI continues displaying hardcoded third-party vendor names and descriptions. Furthermore, `patchrecall/server/types.ts:8` still hardcodes vendor command fields in `Settings`.
- **Evidence**: `patchrecall/src/components/workspace.tsx:15-20, 161-166`:
  ```tsx
  { id: "diagnose", title: "Diagnose baseline", engine: "Your configured checks", description: "Observed results before Aider changes code." },
  { id: "recall", title: "Recall context", engine: "Graphiti", description: "Relevant knowledge from earlier work." },
  ...
  text={phase.status === "running" ? "Aider is preparing the patch..." : "The patch will appear after Aider makes a change."}
  text="Candidate results appear after Aider edits..."
  text="Greptile returned no findings for this candidate..."
  ```
- **Auditor Resolution Requirement**: Bind stage labels and empty-state messaging dynamically to `repairEngine.name` and `reviewEngine.name`, and remove hardcoded vendor fields from `Settings`.

---

## 4. New Findings (NEW-n)

### NEW-01 (Priority: P2)
- **Title**: `GreptileReviewEngine` crashes if `comparisonBranch` ref is not checked out in local repository.
- **File & Line**: `patchrecall/server/engines/greptile.ts:51`
- **Description**: `const currentBaseSha = await git(project.path, ["rev-parse", `${comparisonBranch}^{commit}`], options.signal);` assumes `comparisonBranch` resolves locally. If a repository has a remote default branch that was cloned without a local tracking branch (or a detached HEAD checkout), `git rev-parse` throws an unhandled exception, failing the review phase.
- **Remedy**: Validate comparison branch ref existence before review and fall back to `run.baseSha` or an explicit merge-base calculation.

### NEW-02 (Priority: P2)
- **Title**: Three out of three engines fail completely in offline/airgapped environments.
- **File & Line**: `patchrecall/server/engines/aider.ts`, `patchrecall/server/engines/greptile.ts`, `patchrecall/server/engines/graphiti.ts`
- **Description**: Despite marketing that AutomateCLI "runs locally", all three core engines depend on active internet connectivity: Aider calls Google Gemini API, Greptile calls `app.greptile.com`, and Graphiti connects to remote Neo4j Aura over SSL and Google embeddings. Operating in an offline environment results in immediate failure across all phases.
- **Remedy**: Document explicit internet connectivity requirements in prerequisites and clearly indicate in the UI that "local" refers to orchestration and worktree execution, not offline inference.

### NEW-03 (Priority: P3)
- **Title**: Stale PID lock cleanup can falsely identify an active process on rapid OS PID reuse.
- **File & Line**: `patchrecall/server/store.ts:125`
- **Description**: In `acquireLock()`, a lock is considered stale if `!isPidAlive(parsed.pid) || lockAge > 30_000`. If a process terminates abruptly (e.g. SIGKILL or power outage) and the operating system immediately recycles the same PID to an unrelated long-running background process, the lock will be falsely treated as active for up to 30 seconds.
- **Remedy**: Verify process start time or write a unique lock UUID alongside PID.

---

## 5. Verdict on Convergence

**NOT CONVERGED**:
1. Four active disputes opened:
   - `F01`: Live Neo4j extraction returned 0 facts; recall of accepted convention unverified.
   - `F08` / `F15`: Installer `setup-engines.mjs` bypasses Store single-writer lock, backups, and schema validation.
   - `F18`: Empirical evaluation disproves claimed memory benefit (66.7% without memory vs 58.3% with memory).
   - `F19`: Extensive vendor abstraction leaks in `workspace.tsx` (30 occurrences) and `types.ts`.
2. Three new findings logged (`NEW-01` P2, `NEW-02` P2, `NEW-03` P3).
3. Auditor must resolve disputes in Round 2.
