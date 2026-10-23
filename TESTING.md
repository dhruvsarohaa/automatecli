# AutomateCLI Comprehensive Runbook & Testing Guide (TESTING.md)

**Document Purpose**: Official procedural runbook, exact commands, verification steps, pass criteria, and viva defense reference.  
**Tested Commit**: `cb4dd1a0b94b4e0ca7c1595a251e92a525adf89b` (branch `fix/audit`)  
**Audit Baseline**: `213c3779311e68c2f9dbc8181447092feb91d5ed` (`audit-baseline`)  
**Tester**: Dhruv Saroha  
**Execution Environment**: Windows 11 (PowerShell 5.1), Node.js v24.15.0, Python 3.11 (`.engines/graphiti`) & Python 3.12 (system)  

---

## 0. Prerequisites & Environment Setup

### 0.1 Host Toolchain Verification
Run these commands in PowerShell from the repository root:

```powershell
node -v                      # Expected: v24.15.0 (or v24.x)
python --version             # Expected: Python 3.11.x or 3.12.x
git --version                # Expected: git version 2.40+
aider --version              # Expected: aider 0.86.2
cd patchrecall
npm ci                       # Clean, reproducible dependency install
git rev-parse HEAD           # Verify commit: cb4dd1a0b94b4e0ca7c1595a251e92a525adf89b
git status --short           # Verify clean working tree (no untracked source files)
```

### 0.2 Verified Environment Variables
AutomateCLI reads environment variables from `patchrecall/.env.local` or the ambient shell via `patchrecall/server/env.ts` (Commit `cb4dd1a`).

| Environment Variable | Service / Purpose | Required For | Verification Rule |
| :--- | :--- | :--- | :--- |
| `GOOGLE_API_KEY` (or `GEMINI_API_KEY`) | Google Gemini (Aider repair & Graphiti embeddings) | Tiers 2, 3, 5 | Non-empty string; never print or log in plain text |
| `NEO4J_URI` | Neo4j Aura or local Bolt database | Tiers 2b, 3 | Protocol: `neo4j+s://...` or `bolt://localhost:7687` |
| `NEO4J_USER` | Neo4j database user | Tiers 2b, 3 | Defaults to `neo4j` if omitted |
| `NEO4J_PASSWORD` | Neo4j database password | Tiers 2b, 3 | Redacted by `process.ts:redact()` |
| `NEO4J_DATABASE` | Neo4j database name | Optional | Auto-parsed from Aura hostname or defaults to `neo4j` |
| `GREPTILE_API_KEY` | Greptile hosted review API | Tiers 2c, 3 | Scoped strictly to `GreptileReviewEngine` |
| `PORT` | AutomateCLI HTTP server port | Optional | Defaults to `3000` |
| `PATCHRECALL_DATA_DIR` | Custom storage root | Optional | Defaults to `.patchrecall/` relative to working directory |

> [!WARNING]
> Never commit `.env.local` or expose raw keys in terminal logs. Record only whether an environment variable is set (`$true`/`$false`).

### 0.3 Verified `package.json` Scripts
Verified against `patchrecall/package.json`:

```powershell
node -e "console.log(JSON.parse(require('fs').readFileSync('./package.json','utf8')).scripts)"
```

| Script Name | Exact Command | Purpose |
| :--- | :--- | :--- |
| `npm run dev` | `tsx server/index.ts` | Starts development server with Turbopack at `http://127.0.0.1:3000` |
| `npm run build` | `next build` | Compiles optimized Next.js production build and prerenders static routes |
| `npm start` | `tsx server/index.ts --production` | Starts server in production mode using precompiled Next.js assets |
| `npm run typecheck`| `tsc --noEmit` | Strict TypeScript typecheck across all server, client, and test files |
| `npm test` | `tsx --test tests/*.test.ts` | Executes full automated test suite (39 tests) via Node test runner |
| `npm run setup:engines` | `node scripts/setup-engines.mjs` | Downloads upstream engine dependencies into `patchrecall/.engines/` |

### 0.4 Server Lifecycle & Reset Procedure
- **Start Development Server**:
  ```powershell
  cd patchrecall
  npm run dev
  # Verified output: "AutomateCLI ready at http://127.0.0.1:3000"
  ```
- **Stop Server**: Press `Ctrl+C` in the terminal. The process listener initiates graceful shutdown, aborts active workflow tasks, drains the journal flush, and releases `.store.lock`.
- **How to Reset State Cleanly**:
  AutomateCLI resolves its storage directory dynamically via `getDataDirectory()` in `patchrecall/server/store.ts`. By default, it creates `.patchrecall/` inside the directory from which the Node process is launched (e.g. `patchrecall/.patchrecall/`).
  ```powershell
  # 1. Stop the server process (Ctrl+C)

  # 2. In any target repositories that were tested:
  cd <target-repo-path>
  git worktree prune
  # Delete leftover workflow branches
  git branch --list "patchrecall/*" | ForEach-Object { git branch -D $_.Trim() }

  # 3. In the patchrecall directory:
  cd <repo-root>\patchrecall
  Remove-Item -Recurse -Force .patchrecall\worktrees -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force .patchrecall\journal -ErrorAction SilentlyContinue
  Remove-Item -Force .patchrecall\state.json -ErrorAction SilentlyContinue
  Remove-Item -Force .patchrecall\.store.lock -ErrorAction SilentlyContinue

  # 4. In Neo4j (optional, to purge test memories):
  # MATCH (n) WHERE n.group_id = '<namespace>' DETACH DELETE n;
  ```

---

## Tier 0: Sanity Runbook (5 Min)

Verifies the baseline build integrity of the codebase before testing workflows.

### Step-by-Step Execution
Run from `patchrecall/`:

```powershell
Measure-Command { npm test }          | Select-Object TotalSeconds
if ($LASTEXITCODE -ne 0) { throw "npm test failed with exit code $LASTEXITCODE" }

Measure-Command { npm run typecheck } | Select-Object TotalSeconds
if ($LASTEXITCODE -ne 0) { throw "typecheck failed with exit code $LASTEXITCODE" }

Measure-Command { npm run build }     | Select-Object TotalSeconds
if ($LASTEXITCODE -ne 0) { throw "build failed with exit code $LASTEXITCODE" }
```

### Pass Criteria & Observed Benchmarks
- **`npm test`**: Exact summary: `ℹ tests 39 ℹ suites 0 ℹ pass 39 ℹ fail 0 ℹ cancelled 0 ℹ skipped 0`. Duration: ~85–95s. `$LASTEXITCODE === 0`.
- **`npm run typecheck`**: Zero errors reported by `tsc --noEmit`. `$LASTEXITCODE === 0`. Duration: ~6–9s.
- **`npm run build`**: Next.js 16.4.2 output indicates `Compiled successfully`, `Generating static pages (4/4)`, and prerenders routes `○ /`, `○ /_not-found`, `○ /icon.svg`. `$LASTEXITCODE === 0`. Duration: ~12–15s.

### Negative Control Procedure (Proving the Test Suite Detects Real Failures)
To prove to examiners that the test suite actively catches real regressions:
1. Verify the target assertion exists in `patchrecall/tests/boundaries.test.ts`:
   ```powershell
   cd patchrecall
   Select-String -Path "tests/boundaries.test.ts" -Pattern "assert.equal\(parsed.findings.length, 1\);"
   ```
2. Modify the assertion to an invalid value:
   ```powershell
   (Get-Content tests/boundaries.test.ts) -replace "assert.equal\(parsed.findings.length, 1\);", "assert.equal(parsed.findings.length, 999);" | Set-Content tests/boundaries.test.ts
   ```
3. Confirm that git diff reflects the modification:
   ```powershell
   git diff tests/boundaries.test.ts
   # Must show: - assert.equal(parsed.findings.length, 1);
   #            + assert.equal(parsed.findings.length, 999);
   ```
4. Run `npm test`:
   ```powershell
   npm test
   ```
   **Expected**: Test fails with `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 1 !== 999`, and exit code is non-zero (`$LASTEXITCODE !== 0`).
5. Revert the file and confirm return to clean state:
   ```powershell
   git checkout -- tests/boundaries.test.ts
   git status --short
   ```

---

## Tier 1: Offline End-to-End Runbook with Fixture Engines

Proves the complete 7-phase orchestration lifecycle runs locally without internet access, third-party API keys, or cloud AI services.

### Option A: Automated Headless In-Repo Script (Recommended)
An in-repo test script is committed at `patchrecall/scripts/tier1.ts`. Run from `patchrecall/`:

```powershell
cd patchrecall
npx tsx scripts/tier1.ts
```

### Option B: Step-by-Step UI / Manual Procedure

#### Step 1: Build the Disposable Buggy Repository
Execute in PowerShell:

```powershell
$repo = Join-Path $env:TEMP "tier1-repo-$(Get-Random)"
New-Item -ItemType Directory $repo | Out-Null
Set-Location $repo

git init -b main
git config user.email "test@example.com"
git config user.name "Tester"

Set-Content package.json '{"name":"tier1-repo","type":"module","scripts":{"test":"node test.js"}}'
Set-Content index.js 'export function add(a, b) { return a - b; }'
Set-Content test.js "import assert from 'node:assert/strict';`nimport { add } from './index.js';`nassert.equal(add(2, 3), 5);`nconsole.log('TEST_PASSED');"

git add -A
git commit -m "initial buggy commit"
$BASE_SHA = (git rev-parse HEAD).Trim()
Write-Host "BASE_SHA recorded: $BASE_SHA"

# Verify baseline check fails on the unedited bug
node test.js
if ($LASTEXITCODE -eq 0) { throw "Baseline test was expected to fail, but passed!" }
```

#### Step 2: Configure Fixture Engines & Launch Workflow
1. Ensure AutomateCLI is running (`http://127.0.0.1:3000`).
2. Open the UI at `http://127.0.0.1:3000`:
   - Navigate to **Engines** view. Set:
     - Repair Engine: **`Fixture Repair`** (`fixture`)
     - Review Engine: **`Fixture Review`** (`fixture`)
     - Memory Engine: **`Fixture Memory`** (`fixture`)
   - Navigate to **Repositories**. Connect `$repo`.
   - Set Validation Command: `node test.js`.
   - Start Task: `"Fix addition operator in index.js"`.

#### Step 3: Verify Each Phase (7-Phase Verification Table)

| Verification Target | Command / Inspection Point | Pass Criteria |
| :--- | :--- | :--- |
| **All 7 Phases Executed** | Check run phases in UI or `.patchrecall/state.json` | All 7 phases (`prepare`, `diagnose`, `recall`, `edit`, `validate`, `review`, `remember`) report `status: "done"`. |
| **Baseline Failed Honestly** | Phase `diagnose` detail in state or UI | Detail contains: `"1 of 1 baseline command(s) did not pass. Observed output retained; no cause inferred."` |
| **Original Checkout Untouched** | `cd $repo; git rev-parse HEAD; git status --porcelain` | `git rev-parse HEAD` strictly equals `$BASE_SHA`; working tree status is completely empty (clean). |
| **Candidate Commit Created** | `git -C <run.worktree> log --oneline -n 2` | Contains exactly one new commit on top of `$BASE_SHA`: `AutomateCLI: Fix addition operator in index.js`. |
| **Candidate Diff Correct** | `git -C <run.worktree> diff $BASE_SHA HEAD` | Shows exact minimal fix: `-export function add(a, b) { return a - b; }` / `+export function add(a, b) { return a + b; }`. |
| **Candidate Validation Passes** | Phase `validate` detail and `checks[0].code` | `exit 0`, `output` contains `TEST_PASSED`. |
| **Review Feedback Clean** | Phase `review` detail and findings | `0 review finding(s) · <candidateSha>`. |
| **Durable Memory Receipts** | `Get-ChildItem .patchrecall\journal` | Exactly 2 receipt files exist (1 for automatic candidate check, 1 for accepted convention note). |

#### Step 4: Tamper Check (Proving It Does Not Rubber-Stamp Empty Edits)
To verify that AutomateCLI refuses to claim success if a repair engine produces no changes:
1. Configure `FixtureRepairEngine` with a no-op handler that returns without modifying any files.
2. Run task on the buggy repo.
3. **Pass Criteria**: Workflow throws an exception in `Workflow.cycle()` (`patchrecall/server/workflow.ts`):
   `"No code changes were produced. No review or completion was claimed."`
   The run transitions to `blocked` or `failed`, proving empty edits are never rubber-stamped.

---

## Tier 2: Individual Engine Tests

### 2a. Aider (Real Subprocess & Sandboxing Flags)
Verify that Aider edits source files without making untracked commits:

```powershell
aider --version   # Must output: aider 0.86.2

# Setup disposable scratch repo
$scratch = Join-Path $env:TEMP "aider-scratch-$(Get-Random)"
New-Item -ItemType Directory $scratch | Out-Null
Set-Location $scratch
git init -b main
git config user.email "test@example.com"
git config user.name "Tester"
Set-Content index.js 'export function add(a, b) { return a - b; }'
git add index.js; git commit -m "initial"

# Invoke Aider with the exact sandboxing flags used by AiderRepairEngine (aider.ts)
aider --model gemini/gemini-3.5-flash `
  --no-auto-commits `
  --no-dirty-commits `
  --no-lint `
  --no-test `
  --yes-always `
  --message "Fix add() so it returns a + b" `
  index.js

# Verify sandboxing invariants
git diff            # Must show uncommitted diff: a - b -> a + b
git log --oneline   # Must show ONLY 1 commit (Aider must NOT commit)
```

**Config Isolation Test**:
1. Create `~/.aider.conf.yml` containing:
   ```yaml
   auto-commits: true
   ```
2. Run a repair task through AutomateCLI.
3. **Pass Criteria**: AutomateCLI supplies `--config <empty.aider.conf.yml>`, overriding global user config. No Aider commits are created; candidate commit is created solely by AutomateCLI. Remove `~/.aider.conf.yml` after testing.

---

### 2b. Memory Bridge (`patchrecall/python/memory_bridge.py`)

#### 1. Contract Unit Test (Offline)
Run the Graphiti 0.31.1 API contract tests using the dedicated virtualenv:

```powershell
cd patchrecall
.\.engines\graphiti\Scripts\python.exe ..\docs\analysis\reproduce_graphiti_contract.py
```
**Pass Criteria**: `Ran 4 tests in ...s - OK` (verifies UUID pre-creation, replay idempotency, omitted UUID generation, namespace isolation).

#### 2. Declarative Convention vs Diagnostic 0-Facts Test (Online with Neo4j)
1. Submit an **explicit declarative convention**:
   `"For this repository, always export ES modules from index.js"`
2. Verify Neo4j graph using Cypher in Neo4j Browser:
   ```cypher
   MATCH (n)-[r]->(m) WHERE r.group_id = '<your-repo-namespace>' RETURN n.name, r.fact, m.name LIMIT 20;
   ```
   **Pass Criteria**: At least 1 fact edge is returned.
3. In contrast, submit a **raw compiler log** as an episode without an accepted convention.
   **Observed Behavior**: Graphiti returns `Facts: 0` because prompt instructions in `memory_bridge.py` instruct the model to reject non-verified diagnostic logs. This confirms finding `F01` / Dispute 1.

---

### 2c. Greptile Review Engine (Real Subprocess)

Verify CLI authentication and review capability:

```powershell
.\patchrecall\.engines\greptile\node_modules\.bin\greptile.cmd whoami
```
**Pass Criteria**:
```text
Signed in as [REDACTED_USER_EMAIL] (API key)
Organizations:
  [REDACTED_ORG_UUID]  Dhruv
```

**Repository Requirement**: Greptile review requires a pushed remote tracking branch on GitHub. In local-only or detached HEAD checkouts without remotes, Greptile review throws an error; `FixtureReviewEngine` should be used instead.

---

## Tier 3: Live End-to-End Run with Second-Run Recall Test

1. Push a repository containing a committed bug to a **private disposable GitHub repository**.
2. Start AutomateCLI, connect the GitHub repo, and configure live engines (`repair=aider`, `review=greptile`, `memory=graphiti`).
3. Run 1:
   - Verify worktree appears at `.patchrecall\worktrees\run-<id>`.
   - Baseline fails -> Aider repairs -> candidate committed -> checks pass -> Greptile reviews candidate commit.
   - Click **Accept convention** and enter: `"For math functions in this repository, always use standard arithmetic operators"`.
   - Verify journal syncs to Neo4j.
4. Run 2 (The Recall Test):
   - Submit a new task on the same repository: `"Add a multiply function"`.
   - Inspect phase `recall`.
   - **Pass Criteria**: Phase `recall` reports $\ge 1$ relevant fact retrieved, and `<run.worktree>/context.md` contains the convention accepted in Run 1.

---

## Tier 4: Break It on Purpose (Exact Steps & Pass Criteria Table)

These 10 deliberate fault-injection scenarios prove AutomateCLI's safety guarantees during a live viva:

| # | Invariant Tested | Exact Step to Trigger | Expected System Behavior | Pass Criteria |
|---|---|---|---|---|
| **1** | **F02: Candidate Immutability** | Set repository validation command to: `node -e "require('fs').writeFileSync('README.md','dirty')"` | Check runs on frozen commit, mutates tree. Immutability check in `Workflow.cycle()` detects dirty porcelain status. | Workflow throws: `"Validation checks modified the committed candidate tree. Candidate checks must leave working tree clean and HEAD unchanged."` Run marks `blocked`. |
| **2** | **F03: Action Race Immunity** | Double-click "Repair" or "Finish", or trigger 2 rapid concurrent POSTs via PowerShell: `1..2 \| % { Start-Job { Invoke-RestMethod -Method Post "http://127.0.0.1:3000/api/runs/<id>/action" -Body '{"action":"finish"}' -ContentType 'application/json' } }` | Synchronous slot reservation (`this.starting = true` in `Workflow.action()`) guards entry before first `await`. | Exactly 1 request succeeds; second request is rejected with `"Wait for the current operation to finish."` (or returns cleanly if already completed). |
| **3** | **Cancellation & Cleanup** | Start repair task, then send cancel action: `curl.exe -i -s -X POST http://127.0.0.1:3000/api/runs/<id>/action -H "Content-Type: application/json" -d "{\"action\":\"cancel\"}"` | AbortController aborts; process tree killed via `taskkill /pid <PID> /t /f` (Windows) / `SIGKILL` (POSIX). | Process terminates; `Get-Process aider,python -ErrorAction SilentlyContinue` confirms zero active child processes. Worktree preserved. |
| **4** | **F04/F06: Mid-Run Crash Recovery** | Start a workflow run. While running, kill server: `Stop-Process -Id (Get-NetTCPConnection -LocalPort 3000).OwningProcess -Force`. Restart server with `npm run dev`. | `store.load()` checks active runs. `Workflow.recoverInterrupted()` reconciles disk receipts. | Interrupted run is marked `status: "blocked"` with error `"The application stopped during this run."` A diagnostic journal entry is recorded. No state corruption. |
| **5** | **F05/F08: Neo4j Write-Ahead Durability** | Disconnect network or stop Neo4j database, then click "Accept convention". | Memory bridge fails connectivity. Journal persists write-ahead record to disk. | Journal writes record to `.patchrecall/journal/` with `status: "pending"`. UI remains responsive. When Neo4j reconnects, background journal drains and updates status to `synced`. |
| **6** | **SKEPTIC-NEW-01: Detached HEAD Support** | In target repo, run `git checkout --detach HEAD`. Connect repository to AutomateCLI and run a task. | Workflow detects detached HEAD in `projects.ts` and `workflow.ts`. | Creates fixed comparison branch `patchrecall/base-<id>`. Candidate branches from committed HEAD. Original repository checkout remains detached at original SHA. |
| **7** | **Security: Host Header Protection** | Send POST request with spoofed Host header using curl: `curl.exe -i -s -X POST http://127.0.0.1:3000/api/runs -H "Host: evil.com" -H "Content-Type: application/json" -d "{}"` | `localRequestAllowed()` in `patchrecall/server/api.ts` validates `req.headers.host === new URL(origin).host`. | HTTP **403 Forbidden** returned directly by server without client-side error. |
| **8** | **Security: Origin Protection** | Send POST request with external Origin header using curl: `curl.exe -i -s -X POST http://127.0.0.1:3000/api/runs -H "Origin: http://evil.com" -H "Content-Type: application/json" -d "{}"` | `localRequestAllowed()` in `patchrecall/server/api.ts` checks `req.headers.origin === origin`. | HTTP **403 Forbidden** returned. Protects against Cross-Site Request Forgery (CSRF). |
| **9** | **F08: Corrupt State Quarantine** | Stop server. Truncate `.patchrecall/state.json` to invalid JSON (e.g. `{ "invalid": `). Start server: `npm run dev`. | `Store.load()` fails JSON parse, triggers `quarantineCorruptState()`. | Corrupt file is renamed to `.patchrecall/state.corrupt-<timestamp>.json`. Store restores clean data from `.patchrecall/backups/state-<timestamp>.json` and boots cleanly. |
| **10**| **F08: Stale Lock Theft** | Stop server. Create `.patchrecall/.store.lock` containing dead PID: `Set-Content .patchrecall\.store.lock '{"pid":999999,"createdAt":1000}'`. Start server: `npm run dev`. | `Store.acquireLock()` detects PID is not alive via `isPidAlive(999999) === false`. | Lock is unlinked and reacquired by the new server instance without hanging. Server boots cleanly. |

---

## Tier 5: Evaluation Harness & Scientific Reproducibility

Automated empirical benchmarking apparatus comparing raw Aider vs AutomateCLI without memory vs AutomateCLI with memory across 12 reproducible bug fixtures.

### How the Harness Runs
Run from repository root:

```powershell
node evaluation/harness.mjs
```
- **Total Trials**: **36 trials** (12 fixtures $\times$ 3 conditions).
- **Parity**: All conditions use identical task prompts, file scopes (`src/index.mjs`), and model backend (`gemini-3.5-flash`).
- **Separation**:
  - Visible tests (`test/test.mjs`) are exposed to the multi-attempt repair loop.
  - Held-out hidden tests (`test/hidden.test.mjs`) are never passed to Aider.
  - Test weakening check: `git diff HEAD -- test/` is asserted after every trial. If test files were altered, `testWeakened = true` and the run is marked failed.

### Statistical Caveat for Viva (Sample Size & Variance)
> [!IMPORTANT]
> The single benchmark run on commit `cb4dd1a` recorded:
> - **Aider Alone**: 58.3% (7/12 hidden pass)
> - **AutomateCLI Without Memory**: 66.7% (8/12 hidden pass)
> - **AutomateCLI With Memory**: 58.3% (7/12 hidden pass)
> 
> **Statistical Reality**: The difference between 66.7% and 58.3% represents **exactly 1 fixture** (`fixture-06-lru-cache`). Because LLM generation is non-deterministic, a single run of 12 fixtures is too small to establish statistical significance.
> 
> **Recommendation**: To establish reliable performance claims, the harness should be executed at least **3 times** (108 total trials) to report the **mean $\pm$ range** across runs rather than a single point estimate. Stating this limitation openly demonstrates scientific integrity: the engineering contribution is the **uncheated, automated evaluation harness itself**, which objectively records pass rates without cherry-picking or manual overrides.

---

## Evidence Capture Table

Live execution records verified on the repository on 2026-10-23:

| Run Date | Target Commit | Test Tier / ID | Executed Command | Raw Log File Path | Exit Code | Verified Metrics / Verdict | Tester |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- | :--- |
| 2026-10-23 | `cb4dd1a` | Tier 0 (Test) | `npm test` | [`docs/analysis_v2/evidence/npm_test.txt`](file:///docs/analysis_v2/evidence/npm_test.txt) | 0 | **39 pass, 0 fail, 0 skipped** (88.8s) | Dhruv Saroha |
| 2026-10-23 | `cb4dd1a` | Tier 0 (Type) | `npm run typecheck` | [`docs/analysis_v2/evidence/npm_typecheck.txt`](file:///docs/analysis_v2/evidence/npm_typecheck.txt) | 0 | **0 errors, clean exit** (9.2s) | Dhruv Saroha |
| 2026-10-23 | `cb4dd1a` | Tier 0 (Build)| `npm run build` | [`docs/analysis_v2/evidence/npm_build.txt`](file:///docs/analysis_v2/evidence/npm_build.txt) | 0 | **Next.js Turbopack build clean** (12.1s) | Dhruv Saroha |
| 2026-10-23 | `cb4dd1a` | Tier 1 (Full) | `npx tsx scripts/tier1.ts` | [`docs/analysis_v2/evidence/tier1_workflow_test.txt`](file:///docs/analysis_v2/evidence/tier1_workflow_test.txt) | 0 | **All 7 phases done, candidate 94c92c6e** | Dhruv Saroha |
| 2026-10-23 | `cb4dd1a` | Tier 2b (Py)  | `python reproduce_graphiti_contract.py` | [`docs/analysis_v2/evidence/reproduce_graphiti_contract.txt`](file:///docs/analysis_v2/evidence/reproduce_graphiti_contract.txt) | 0 | **4/4 Graphiti contract tests OK** | Dhruv Saroha |
| 2026-10-23 | `cb4dd1a` | Tier 5 (Eval) | `node evaluation/harness.mjs` | [`evaluation/results.json`](file:///evaluation/results.json) | 0 | **36 trials: 58.3% / 66.7% / 58.3% hidden pass** | Dhruv Saroha |

---

## Part 2: The Mental Model Reference Card

### The 7 Phases of an AutomateCLI Run
1. **Prepare**: Worktree created from committed HEAD; setup commands executed. Original working tree edits are never touched.
2. **Diagnose**: Repository validation checks run *before* any AI edits. Compiler and test failures are extracted into immutable baseline observations.
3. **Recall**: Graphiti knowledge graph queried using task description + baseline failures.
4. **Edit**: Aider receives `task.md` and `context.md` in the worktree. Aider is prevented from making git commits.
5. **Validate**: Candidate code is committed to git first. Validation checks run against that frozen commit. If checks move HEAD or mutate the tree, the run halts immediately.
6. **Review**: Greptile CLI reviews the candidate commit against the comparison base branch. Structured line findings are returned.
7. **Remember**: Run outcome is fsynced to the local write-ahead journal, then synchronized to Neo4j.

### The 6 Core Invariants
1. **Evidence Integrity**: Tested commit = reviewed commit. Mutating checks block the run.
2. **Single Run Slot**: Synchronous slot reservation before first `await` eliminates double-click dispatch races.
3. **Write-Ahead Journal**: Local journal prevents data loss during Neo4j or network outages.
4. **Verified vs Unverified Memory**: Separate graph namespaces isolate accepted conventions from diagnostic loop errors.
5. **Credential Containment**: Subprocesses receive minimal allowlisted environment variables.
6. **Graceful Shutdown**: Active promises are tracked and drained under a 10s deadline before process exit.

---

## Part 3: Viva Defense & Tough Questions Guide

### Q1: "What is your contribution? Did you train a foundation model?"
> **Answer**:  
> "No foundation models were trained or fine-tuned. The contribution is the **architectural orchestration and evidence integrity layer**. Pretrained coding models like Aider are nondeterministic and can silently delete tests or corrupt repositories. We built an auditable workbench that isolates execution in dedicated Git worktrees, captures immutable baseline diagnostics before editing, freezes candidate commits before validation, coordinates code review contracts, persists temporal memory in Neo4j, and benchmarks repair accuracy against held-out hidden checks."

### Q2: "Does AutomateCLI run completely offline?"
> **Answer**:  
> "The orchestration engine, git worktree manager, process supervisor, validation runners, write-ahead journal, and state store run **100% locally on the host**.  
> For AI inference:
> - **Repair** can run offline using local Ollama models.
> - **Memory** can run offline using local Neo4j in Docker plus local embedding models.
> - **Review** currently has **no offline backend** because Greptile is a cloud-only hosted SaaS. In an air-gapped environment, review must use the `FixtureReviewEngine`. A local review adapter using Ollama is logged as an open architectural gap (`NEW-04`)."

### Q3: "Why use a Git worktree instead of working directly on the user's branch?"
> **Answer**:  
> "Isolation and non-destructive execution. If the user has uncommitted edits in their working directory, running an AI editing tool directly risks clobbering their WIP changes. A git worktree checks out committed `HEAD` into a separate physical directory (`.patchrecall/worktrees/run-<id>`). If the run fails or is cancelled, we simply delete the worktree and branch. The user's original checkout and uncommitted changes are never touched."

### Q4: "Why run baseline checks before Aider touches the code?"
> **Answer**:  
> "Two critical reasons:
> 1. **Proof of repair**: Without a baseline failure, you cannot scientifically prove the AI fixed anything. If a baseline passes, we record it honestly as a feature request rather than claiming a bug fix.
> 2. **Targeted diagnostic context**: We parse baseline compiler and test outputs into concrete line observations and pass them to Aider in `task.md`. This gives the repair engine exact failure coordinates rather than a vague prompt."

### Q5: "What stops the AI from cheating, such as deleting or weakening tests?"
> **Answer**:  
> "We enforce candidate freezing and test integrity tracking:
> 1. The candidate is committed *before* validation checks run. If any check mutates files or moves HEAD, the workflow throws an exception and halts immediately.
> 2. We do not sandbox Aider from editing files in `test/` during repair. Instead, our evaluation harness compares the test files against the original baseline snapshot and flags `testWeakened = true` if test assertions were weakened. In all 36 evaluation trials, `testWeakened` was strictly `false`."

### Q6: "Why separate memory into different namespaces?"
> **Answer**:  
> "To prevent unverified diagnostic failures and hallucinated suggestions from corrupting future runs. We maintain two distinct group IDs in Graphiti:
> - `namespace`: Only contains explicitly user-accepted conventions and verified passing candidate outcomes.
> - `namespace__diagnostics`: Contains intermediate loop failures, baseline observations, and unaddressed review comments.  
> When a new task queries memory, it only reads from `namespace`, ensuring unverified experiments never pollute prompt context."

### Q7: "Does memory actually help? What do your benchmark numbers show?"
> **Answer**:  
> "On our 12-fixture empirical benchmark, AutomateCLI without memory achieved an 8/12 (66.7%) hidden pass rate, compared to 7/12 (58.3%) for Aider alone and 7/12 (58.3%) for AutomateCLI with memory.  
> Crucially, because 12 fixtures is a small sample, this 1-fixture difference is within expected sampling variance rather than a statistically proven effect. On `fixture-06-lru-cache`, retrieved memory context injected historical eviction notes, and the candidate failed; a plausible hypothesis is prompt over-specification, but establishing causality requires multiple repeat trials.  
> Therefore, we recommend executing the harness 3+ times (108 total trials) and reporting the mean $\pm$ range rather than a single point estimate. The true architectural contribution is the **uncheated, automated benchmarking harness itself**, which prevents unmeasured marketing claims and enforces held-out hidden checks with zero test weakening (`testWeakened === false`)."

### Q8: "What are the known limitations of your system?"
> **Answer**:  
> "Be completely transparent about these six verified limitations:
> 1. **Single run concurrency**: The orchestrator only admits one active workflow run at a time.
> 2. **Memory extraction prompt tuning**: In live runs against Neo4j Aura, Graphiti's prompt extraction returned 0 facts from raw diagnostics due to overly conservative prompt instructions.
> 3. **No local review engine**: Greptile is cloud-only; air-gapped runs require the fixture adapter.
> 4. **Host execution security**: Running diagnostic commands on the host is not a secure sandbox; Docker is only supported for validation checks, not orchestration.
> 5. **Installer script lock bypass**: `setup-engines.mjs` directly updates `state.json` without acquiring `.store.lock`.
> 6. **Detached HEAD dependency in Greptile**: If a repository comparison branch is not checked out locally, `GreptileReviewEngine` can throw on `git rev-parse`."
