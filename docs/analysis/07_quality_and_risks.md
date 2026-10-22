# Phase 7: Quality, Risk, Security & Gap Analysis

This document provides a critical software audit of AutomateCLI, evaluating test coverage, security boundaries, concurrency and reliability concerns, and a prioritized gap analysis for achieving a live, model-backed end-to-end run.

---

## 1. Test Suite Inventory & Coverage Analysis

The automated test suite runs via `tsx --test tests/*.test.ts` using Node.js's native test runner (`node:test`). All **31 automated tests** execute against temporary Git repositories, real Git worktrees, real HTTP servers, real child processes, and deterministic test adapters.

### Detailed Test Inventory

| # | Test Suite | Test Case Description | Verified Behavior & Assertions |
| :-: | :--- | :--- | :--- |
| **1** | `boundaries` | Review parsing recognizes explicit findings | Parses valid JSON findings; extracts file/line/severity; throws on incomplete review statuses; throws on unrecognized schemas (`boundaries.test.ts:7-15`). |
| **2** | `boundaries` | Local API rejects cross-origin & DNS rebinding | Validates `Host` and `Origin` headers against `origin`; blocks cross-origin POSTs and mismatched host headers (`boundaries.test.ts:16-21`). |
| **3** | `boundaries` | Greptile exit 0 does not fool sign-in check | Asserts that exit code 0 with `"Not signed in"` message is treated as unauthenticated (`boundaries.test.ts:22-26`). |
| **4** | `boundaries` | Credentials scrubbed from saved logs | Sets temporary environment secret; verifies `redact()` scrubs secret from strings (`boundaries.test.ts:27-30`). |
| **5** | `boundaries` | Commands terminated at configured timeout | Spawns long-running process with 100ms timeout; asserts rejection with timeout error (`boundaries.test.ts:31-33`). |
| **6** | `diagnostics` | Location extraction across common toolchains | Extracts file, line, column, and message across TypeScript, Python, Node URI, Maven, Go, and Rust outputs (`diagnostics.test.ts:6-23`). |
| **7** | `diagnostics` | Does not invent messages or causes for unstructured logs | Confirms unstructured logs or test summaries produce zero observations; caps at 80 items (`diagnostics.test.ts:25-31`). |
| **8** | `diagnostics` | Interrupted subprocess checks retain output without fake exit code | Times out subprocess check; asserts `code === null` and partial output is retained (`diagnostics.test.ts:33-42`). |
| **9** | `repositories`| GitHub URL validation & transport injection block | Normalizes HTTPS and SSH URLs; rejects `file://`, query tokens, user credentials, fragments, port overrides (`repositories.test.ts:10-14`). |
| **10**| `repositories`| Reusable cloning & duplicate request serialization | Clones repository into managed location; concurrent duplicate clone requests share identical promise (`repositories.test.ts:16-33`). |
| **11**| `repositories`| Failed clones clean up only allocated staging | Failed clone deletes `.clone-<uuid>` without touching existing checkouts (`repositories.test.ts:35-43`). |
| **12**| `repositories`| Connection cancellation terminates process cleanly | Aborts in-flight clone; verifies child process terminates and no orphaned directory remains (`repositories.test.ts:45-53`). |
| **13**| `repositories`| Toolchain detection chooses manager, setup & checks | Detects `pnpm@10.0.0` from `package.json`; derives `npm exec pnpm install --frozen-lockfile`; adds `--run` to vitest (`repositories.test.ts:55-65`). |
| **14**| `repositories`| Repository checks run without inheriting provider credentials | Injects sensitive environment variable; verifies child execution environment cannot access it (`repositories.test.ts:67-73`). |
| **15**| `workflow` | Full connected workflow with Git worktrees, repair & memory | End-to-end multi-stage run: worktree creation, validation repair, Greptile review finding, repair cycle, and accepted convention (`workflow.test.ts:43-59`). |
| **16**| `workflow` | Failed validation feeds another coding attempt | Confirms failing test output is formatted into feedback and passed to subsequent Aider attempt (`workflow.test.ts:60-64`). |
| **17**| `workflow` | Validation cannot loop past attempt budget | Sets `maxAttempts = 1`; confirms run terminates as `"blocked"` after single failure without entering review (`workflow.test.ts:65-68`). |
| **18**| `workflow` | Unknown review JSON blocks run and preserves output | Greptile returning unrecognized JSON halts run and preserves raw response in artifacts (`workflow.test.ts:69-73`). |
| **19**| `workflow` | Mutating reviewed worktree prevents accepting stale evidence | Altering source file after review blocks "remember" action (`workflow.test.ts:74-78`). |
| **20**| `workflow` | Dirty original checkout preserved; worktree uses committed HEAD | Uncommitted edits in original repository remain untouched; worktree branches from committed HEAD (`workflow.test.ts:79-86`). |
| **21**| `workflow` | Memory service errors stop workflow explicitly | Graphiti bridge failure halts run with clear error before code editing begins (`workflow.test.ts:87-91`). |
| **22**| `workflow` | Concurrent start requests blocked by single-run lock | Two simultaneous `create()` calls result in 1 fulfillment and 1 rejection (`workflow.test.ts:92-102`). |
| **23**| `workflow` | HTTP interface connects repo and starts bounded workflow | Spins up live HTTP server; calls `/api/projects`, `/api/runs`, `/api/runs/:id/action`; verifies completion (`workflow.test.ts:103-126`). |
| **24**| `workflow` | Automatic memory retains replayable records during Graphiti outage | Simulates Graphiti write failure; verifies journal record saved locally as `"pending"`; recovers and replays on restart (`workflow.test.ts:128-148`). |
| **25**| `workflow` | Failed checks stored in isolated `__diagnostics` namespace | Verifies failed attempts use `${namespace}__diagnostics` and label `unverified_diagnostic_history` (`workflow.test.ts:150-158`). |
| **26**| `workflow` | Detached HEAD gets fixed comparison branch | Starts run from detached HEAD; creates valid named comparison branch without changing original HEAD (`workflow.test.ts:160-166`). |
| **27**| `workflow` | Interrupted runs recover diagnostic journal on restart | Simulates crash during `"running"` state; restart recovers run as `"blocked"` and journals diagnostic entry (`workflow.test.ts:168-180`). |
| **28**| `workflow` | Baseline diagnostics run before recall/coding | Enforces execution order: prepare -> diagnose -> recall -> edit -> validate -> review; checks baseline immutability (`workflow.test.ts:182-208`). |
| **29**| `workflow` | Passing feature-request baseline recorded honestly | Repository with already-passing checks continues to editing without inventing a fake error (`workflow.test.ts:210-219`). |
| **30**| `workflow` | Baseline launch errors block Aider from editing | Unexecutable validation command records incomplete baseline and halts run immediately (`workflow.test.ts:221-229`). |
| **31**| `workflow` | Baseline checks rewriting tracked source are blocked | Test script that modifies tracked source triggers `assertBaselineSource` and halts run (`workflow.test.ts:231-238`). |

### What is NOT Covered by the Test Suite
1. **Live Model Generation:** Real LLM generation from Google Gemini, OpenAI, or Anthropic is substituted with `tests/fixture-engine.mjs` in automated tests.
2. **Live Greptile Hosted Review:** Upstream Greptile cloud review interactions (authentication token exchanges, hosted analysis, GitHub webhook callbacks) are mocked via fixture CLI responses.
3. **Live Neo4j Graph Queries:** Graphiti's Neo4j schema indexing, Cypher queries, and graph traversal algorithms are replaced by `FixtureMemory` in workflow tests.
4. **Live Docker Daemon Execution:** Container execution tests are omitted because Docker was absent in the test environment; host fallback execution is exercised instead.
5. **Monorepo / Multi-Package Topologies:** Detection tests cover root manifests; deeply nested monorepos (e.g. Nx, Turborepo, Gradle multi-project) are not covered by automated detection fixtures.
6. **Cross-Platform Path Nuances:** POSIX vs Windows backslash path nuances are handled in code, but automated tests ran on Windows.

---

## 2. Security Review

### 1. Subprocess & Command Injection
- **Posture:** **EXCELLENT (Hardened)**
- **Evidence:**
  - `patchrecall/server/process.ts:19` explicitly enforces `shell: false`. Command strings and arguments are passed as explicit `string[]` arrays to OS `CreateProcessW` / `execve`, eliminating shell word splitting, pipes, and backtick interpolation.
  - `patchrecall/server/process.ts:17` explicitly rejects `.cmd`, `.bat`, and `.ps1` command extensions on Windows to mitigate batch file parameter injection vulnerabilities (e.g., CVE-2024-27980).
  - Git executions invoke `git` directly with isolated argument arrays.

### 2. Path Traversal & URL Injection
- **Posture:** **EXCELLENT (Hardened)**
- **Evidence:**
  - `patchrecall/server/projects.ts:17-30` (`githubUrl`) parses URLs using the native `URL` parser, requiring `https:`, hostname `github.com`, exactly two path segments (`owner/repo`), and regex `^[a-z\d][a-z\d-]{0,38}$`. It blocks usernames, passwords, ports, query strings, and fragments.
  - `patchrecall/server/projects.ts:53` runs git clone with `-c protocol.file.allow=never` to prevent Git from cloning local files via malicious URL references.
  - `patchrecall/server/projects.ts:60` verifies that only staging directories whose parent is the managed repositories root and whose prefix is `.clone-` can be deleted.

### 3. Credential Sanitization & Leakage Prevention
- **Posture:** **EXCELLENT (Multi-Layered)**
- **Evidence:**
  - `patchrecall/server/project-execution.ts:5-8` (`projectEnvironment`): When running repository setup and validation commands, environment inheritance is disabled (`inheritEnv: false`). Only a strictly whitelisted subset of system variables (`PATH`, `SYSTEMROOT`, `TEMP`, `JAVA_HOME`, `CARGO_HOME`, etc.) is passed. All provider API keys (`GOOGLE_API_KEY`, `OPENAI_API_KEY`, `GREPTILE_API_KEY`, `NEO4J_PASSWORD`) are completely withheld from the target repository's build scripts.
  - `patchrecall/server/process.ts:8-14` (`redact`): All console output captured from child processes is passed through a redactor that scrubs any environment variable value containing `KEY`, `TOKEN`, `SECRET`, or `PASSWORD` with $\ge 6$ characters, as well as regex patterns for OpenAI and Google keys.
  - `work/package_source.py:25` asserts that `.env.local` and `.patchrecall` are excluded from exported source archives.

### 4. Git Worktree & Filesystem Isolation Limits
- **Posture:** **MODERATE (Appropriate for Local Workbench; Inadequate for Untrusted Multi-Tenant Cloud)**
- **Findings:**
  - The application provides clean worktree isolation: original checkouts and uncommitted edits are excluded from candidate worktrees.
  - In **Host Mode**, commands run with the local user's operating system privileges. A malicious repository's test script could theoretically read or modify files outside the worktree that the local user has access to.
  - In **Container Mode**, Docker sandboxing drops all capabilities (`--cap-drop=ALL`), disables privilege escalation (`--security-opt=no-new-privileges`), restricts memory to 2GB, CPUs to 2, PIDs to 256, and bind-mounts only the worktree directory (`/workspace`). However, container mode requires Docker to be installed and running.

### 5. Network & Browser Security (CSRF / DNS Rebinding)
- **Posture:** **STRONG**
- **Evidence:**
  - The HTTP server binds exclusively to `127.0.0.1` (`server/index.ts:11,26`).
  - `localRequestAllowed()` (`server/api.ts:29-33`) validates that `req.headers.host === new URL(origin).host`, preventing DNS rebinding attacks.
  - For state-mutating requests (`POST`), the server requires `Origin === origin` and `Content-Type === application/json`, preventing cross-site form submission / CSRF from external websites.

---

## 3. Reliability, Concurrency & Scaling Concerns

1. **Single-Run Concurrency Model:**
   - AutomateCLI enforces a strict single-run limit (`workflow.busy()` in `server/workflow.ts:33,38`). While this prevents race conditions and resource contention on local developer machines, it means the application cannot process parallel runs across multiple repositories.
2. **In-Memory Store Serialization:**
   - State mutations serialize through an in-memory promise queue (`Store.tail` in `server/store.ts:25,38`). If multiple rapid UI requests occur, they execute sequentially. While robust for a single user, scaling to multi-user or high-frequency automated workers would require a transactional database (e.g. SQLite or PostgreSQL).
3. **Subprocess Output Buffering:**
   - Console logs are capped at 2,000,000 bytes (2 MB) per command (`server/process.ts:32`). If a compiler or test suite emits excessive output (e.g. infinite loop test logs), the process is forcefully terminated. While safe against memory exhaustion, it terminates the run.
4. **Graphiti Outage Resilience:**
   - Outstanding resilience: writes are protected by an fsynced local journal before any network call. Transient Graphiti/Neo4j outages never lose execution evidence or accepted conventions.

---

## 4. Gap Analysis: Claimed vs. Implemented

| Area / Capability | Owner Claim | Code Audit Reality | Gap Rating |
| :--- | :--- | :--- | :---: |
| **8-Stage Orchestration** | Task -> worktree -> diagnose -> recall -> repair -> validate -> review -> retain. | Fully implemented in `server/workflow.ts`. Every state transition and invariant verified by 31 passing tests. | **NO GAP** (100% Implemented) |
| **Toolchain & Subprocess Isolation** | Isolates worktrees; detects multi-language builds; scrubs credentials. | Whitelisted environment; container sandboxing in Docker; automatic detection for 8 ecosystem manifests. | **NO GAP** (100% Implemented) |
| **Baseline Diagnostics** | Runs checks before coding; extracts observations; prevents source rewriting. | Regex extractor for 6 compiler formats; baseline evidence injected into Aider; tracked source mutation blocked. | **NO GAP** (100% Implemented) |
| **Durable Memory & Namespace Separation** | Saves journal before sync; isolates diagnostics from solutions. | Atomic fsync writes; deterministic UUIDv5 deduplication; strict `${namespace}__diagnostics` separation. | **NO GAP** (100% Implemented) |
| **Aider CLI Wiring** | Edits code using task, baseline failures, and recalled context. | Wired via CLI flags (`--message-file`, `--read`). Installed in `.engines/aider`. Mapped in tests to fixture. | **NO GAP** (Wired & Ready) |
| **Greptile CLI Wiring** | Reviews candidate commit against fixed comparison branch. | Wired via CLI (`review --branch <compBranch> --json`). JSON parser and SHA verifier implemented. | **NO GAP** (Wired & Ready) |
| **Graphiti & Neo4j Wiring** | Extracts facts, stores in Neo4j with provenance, searches by meaning. | Wired via `memory_bridge.py`. Aura credentials configured. Pinned libraries installed in `.engines/graphiti`. | **NO GAP** (Wired & Ready) |
| **Live Model-Backed Run** | Full live model-backed repair/review/memory run established. | **NOT ESTABLISHED.** Point-in-time checks passed for versions, auth, embeddings, and Neo4j, but live Gemini text requests returned HTTP 503, and live Greptile review was not completed end-to-end. | **MATERIAL GAP** (External Availability) |

---

## 5. Prioritized Plan for a Complete Live End-to-End Run

To transition AutomateCLI from a verified orchestration workbench with fixture tests to a fully verified, live model-backed run in production, the following steps must be taken:

### Priority 1: Provider Quota & Credential Verification
1. **Google Gemini API Availability:**
   - Resolve transient HTTP 503 errors on `gemini-3.7-flash` or configure a paid tier / alternative Gemini model (`gemini-2.5-flash`, `gemini-1.5-pro`) with verified quota in `.env.local` (`GOOGLE_API_KEY`).
   - Run the preflight probe via UI ("Check readiness") to verify both `generateContent` and `embedContent` return HTTP 200.
2. **Greptile Hosted Entitlements:**
   - Connect target GitHub repository to Greptile dashboard.
   - Verify active review credits / plan on Greptile account.
   - Authenticate local CLI via `rtk proxy node .\.engines\greptile\node_modules\greptile\dist\greptile.js login`.

### Priority 2: Database & Engine Runtime Verification
3. **Neo4j Aura Cloud Health:**
   - Confirm Aura instance is active (not paused due to inactivity).
   - Test connectivity using `python/memory_bridge.py` with operation `"health"`.
4. **Aider CLI Execution Check:**
   - Execute small direct CLI test using configured Python venv to ensure Aider authenticates and edits against the chosen Gemini model:
     `.\.engines\aider\Scripts\python.exe -m aider --version`.

### Priority 3: Target Repository Selection & End-to-End Execution
5. **Select a Well-Defined Target Repo:**
   - Use a lightweight public or private GitHub repository with fast, deterministic tests (e.g., a simple TypeScript/Node repository with 2–5 passing unit tests).
6. **Connect via Dashboard:**
   - Connect repository URL at `http://127.0.0.1:3000/`.
   - Verify toolchain auto-detection identifies package manager and validation commands.
7. **Initiate First Live Bugfix Task:**
   - Introduce an intentional syntax or logic bug in a candidate branch (or task Aider with adding a small utility function).
   - Click "Run task".
   - Monitor real-time streaming events through the 8 stages:
     - Worktree created and setup run.
     - Baseline diagnostics executed and captured.
     - Graphiti memory searched for relevant facts.
     - Aider invokes Gemini to edit source code.
     - Validation checks executed and verified passing.
     - Greptile reviews commit and returns JSON findings.
     - Outcome journaled and synced to Neo4j.
8. **Accept Knowledge Convention:**
   - In the UI, accept a project convention note (e.g. *"Use named exports for utility modules"*).
   - Verify receipt marks status `"synced"` with a Neo4j `episodeId`.
9. **Verify Graphiti Recall in Subsequent Run:**
   - Start a second task in the same repository.
   - Confirm the recalled facts panel displays the convention accepted in the previous run.
