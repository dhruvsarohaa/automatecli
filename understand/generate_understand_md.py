#!/usr/bin/env python3
"""
Generate the complete, authoritative UNDERSTAND.md file containing all 20 required sections in order.
"""

import os
import re

OUTPUT_PATH = "UNDERSTAND.md"

def sanitize(text):
    text = re.sub(r'[A-Za-z]:\\[Uu]sers\\[^\s\\/]+', '<REDACTED_USER_PATH>', text)
    text = re.sub(r'/[Uu]sers/[^\s/]+', '<REDACTED_USER_PATH>', text)
    text = re.sub(r'[\w\.-]+@[\w\.-]+\.\w+', '<REDACTED_EMAIL>', text)
    return text

def build_understand_md():
    sections = []

    # Staleness stamp (SHA and date)
    sections.append("""# AutomateCLI Architecture, Operation, & Verification Specification (UNDERSTAND.md)

**Commit SHA**: `cb4dd1a0b94b4e0ca7c1595a251e92a525adf89b` (branch `fix/audit`)  
**Date**: 23 October 2026  
**Status**: Authoritative Reference Specification  

---
""")

    # Section 1: Project in one paragraph
    sections.append("""## 1. Project in One Paragraph

AutomateCLI (internally referenced across filesystem paths and legacy configs as `patchrecall`) is a local, AI-assisted code repair, verification, and memory workbench designed for developers connecting GitHub URLs or local Git checkouts. It orchestrates three independent external engines behind strict adapter boundaries: autonomous code repair via Aider (`aider-chat==0.86.2`), static code review gatekeeping via Greptile (`greptile@3.6.2`), and temporal graph memory via Graphiti (`graphiti-core==0.31.1`) backed by Neo4j and Google Gemini/OpenAI. The system executes a rigorous 7-phase repair loop (`prepare` -> `diagnose` -> `recall` -> `edit` -> `validate` -> `review` -> `remember`) inside isolated Git worktrees. **What it is not**: AutomateCLI does **not** train, fine-tune, or update the weights or adapters of foundation models; it does not deploy a public multi-tenant cloud service; it does not automatically push or merge code to remote repositories; and it does not invent errors or synthesize passing test outcomes when baselines pass or external services fail.
""")

    # Section 2: Tech stack, versions, and how to install/run/test/build/reset
    sections.append("""## 2. Tech Stack, Versions, and Execution Guide

### 2.1 Core Technologies & Pinned Versions
- **Runtime & Language**: Node.js `v24.x` (verified on `v24.15.0`), TypeScript `5.9.3` (`tsconfig.json`), Python `3.12` (system toolchains) & Python `3.11/3.12` (`.engines/`).
- **Web Frontend**: Next.js `16.4.2` (`App Router`, Turbopack enabled), React `19.3.1`, React DOM `19.3.1`, Motion `14.3.0`, Radix UI Dialog `1.1.15`, Phosphor Icons `2.1.10`, Tailwind CSS `4.1.14` (`@tailwindcss/postcss`).
- **Validation & Schemas**: Zod `4.1.12`.
- **Database**: Neo4j Community `5.26` (via Docker Compose) or Neo4j Aura (cloud Bolt instance).
- **Subprocess Engines**:
  - Aider: `aider-chat==0.86.2` (Python 3.12 venv in `patchrecall/.engines/aider/`).
  - Graphiti: `graphiti-core[google-genai]==0.31.1` (Python 3.12 venv in `patchrecall/.engines/graphiti/`).
  - Greptile CLI: `greptile@3.6.2` (Node module in `patchrecall/.engines/greptile/`).

### 2.2 Verified Installation, Run, Test, Build, and Reset Commands

All commands are run from `patchrecall/` unless specified:

```powershell
# 1. Dependency Installation
cd patchrecall
npm ci
# Verified: clean install of all dependencies from package-lock.json

# 2. Engine Provisioning
npm run setup:engines
# Exact command: node scripts/setup-engines.mjs
# Output: Provisions Python 3.12, creates .engines/aider and .engines/graphiti virtualenvs,
# installs greptile@3.6.2, writes .engines/commands.json, updates state.json.

# 3. Development Server
npm run dev
# Exact command: tsx server/index.ts
# Verified output: "AutomateCLI ready at http://127.0.0.1:3000"

# 4. Strict Typecheck
npm run typecheck
# Exact command: tsc --noEmit
# Verified output: clean exit (code 0), 0 type errors across all ts/tsx files.

# 5. Automated Test Suite (39 Tests)
npm test
# Exact command: tsx --test tests/*.test.ts
# Real output on commit cb4dd1a:
# ℹ tests 39
# ℹ suites 0
# ℹ pass 39
# ℹ fail 0
# ℹ cancelled 0
# ℹ skipped 0
# Duration: ~75-90 seconds. Exit code: 0.

# 6. Production Build
npm run build
# Exact command: next build
# Output: Next.js Turbopack compiles successfully, prerenders static pages:
# ○ /
# ○ /_not-found
# ○ /icon.svg
# Exit code: 0.

# 7. Production Start
npm start
# Exact command: tsx server/index.ts --production
# Output: Serves precompiled production Next.js app on http://127.0.0.1:3000.

# 8. Offline End-to-End Tier 1 Integration Test
npx tsx scripts/tier1.ts
# Output: Initialises disposable git repo, runs all 7 phases with Fixture engines,
# records candidate commit, verifies diff, accepts convention, writes memory receipt. Exit code: 0.

# 9. Clean Reset Procedure
# Stop the server process (Ctrl+C). In PowerShell:
cd patchrecall
Remove-Item -Recurse -Force .patchrecall\worktrees -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force .patchrecall\journal -ErrorAction SilentlyContinue
Remove-Item -Force .patchrecall\state.json -ErrorAction SilentlyContinue
Remove-Item -Force .patchrecall\.store.lock -ErrorAction SilentlyContinue
git worktree prune
```
""")

    # Section 3: Repository Map
    sections.append("""## 3. Repository Map

```text
project-root/
├── .env.example                                  # Root env var reference template
├── .gitignore                                     # Root git ignore specification
├── TESTING.md                                     # Comprehensive testing runbook, verification tiers & viva guide
├── UNDERSTAND.md                                  # Authoritative onboarding, architecture & verification specification
├── evaluation/                                    # Gate 5 empirical evaluation benchmarking suite
│   ├── harness.mjs                                # 36-trial benchmark harness comparing 3 conditions across 12 fixtures
│   ├── setup_fixtures.mjs                         # Materializes the 12 buggy fixture projects with hidden tests
│   ├── report.md                                  # Generated benchmark report and comparison tables
│   ├── results.json                               # Raw trial dataset (36 records)
│   └── fixtures/                                  # 12 self-contained code repair benchmarks
│       ├── fixture-01-off-by-one/                 # Array pagination boundary slicing
│       ├── fixture-02-iso-timestamp-z/            # Strict ISO-8601 UTC timestamp formatting
│       ├── fixture-03-deep-clone/                 # Deep cloning with Date, RegExp & circular references
│       ├── fixture-04-backoff-jitter/             # Exponential backoff calculation with full jitter
│       ├── fixture-05-url-sanitizer/              # URL protocol sanitizer (javascript:/data: bypasses)
│       ├── fixture-06-lru-cache/                  # LRU cache recency refresh on get()
│       ├── fixture-07-semver-comparator/          # Semantic version comparator (multi-digit & prerelease)
│       ├── fixture-08-token-bucket/               # Continuous token bucket rate limiter
│       ├── fixture-09-query-string/               # Query string parser with '+' decoding & array keys
│       ├── fixture-10-csv-parser/                 # CSV line parser respecting quoted commas & escaped quotes
│       ├── fixture-11-retry-predicate/            # Async retry with shouldRetry predicate
│       └── fixture-12-event-emitter/              # Safe event emitter iteration during listener off()
├── patchrecall/                                   # Primary application workspace (AutomateCLI)
│   ├── .env.example                               # Application environment variable template
│   ├── .gitignore                                 # Application git ignore specification
│   ├── compose.yaml                               # Docker Compose definition for local Neo4j 5.26 Community
│   ├── next.config.ts                             # Next.js 16 configuration (Turbopack, security headers)
│   ├── package.json                               # NPM manifest, dependencies and scripts
│   ├── postcss.config.mjs                         # PostCSS Tailwind CSS v4 pipeline
│   ├── tsconfig.json                              # TypeScript strict configuration
│   ├── DESIGN.md                                  # Visual design tokens, palette & 7-stage evidence spec
│   ├── PRODUCT.md                                 # Product platform, users, constraints & principles
│   ├── README.md                                  # User manual, operating instructions & quickstart
│   ├── SECURITY.md                                # Security model, container isolation & env scoping
│   ├── THIRD_PARTY_NOTICES.md                     # Upstream attribution & open source notices
│   ├── needed.md                                  # Operating prerequisites, installed inventory & limits
│   ├── .surface-direction.md                      # UI surface thesis, palette contracts & viewport rules
│   ├── .impeccable/                               # Design system audit metadata & review verdicts
│   │   ├── design.json                            # Machine-readable design tokens and component specs
│   │   ├── review/                                # Delegated finish review reports & detector lint data
│   │   └── surfaces/                              # UI surface specifications for main workspace
│   ├── python/                                    # Python bridges for external engines
│   │   └── memory_bridge.py                       # CLI bridge connecting Graphiti Core to Neo4j
│   ├── scripts/                                   # Automation and testing scripts
│   │   ├── setup-engines.mjs                      # Downloads & provisions upstream engines in .engines/
│   │   └── tier1.ts                               # Offline end-to-end integration test with Fixture engines
│   ├── server/                                    # Backend server implementation
│   │   ├── index.ts                               # HTTP server bootstrap, graceful shutdown & lock cleanup
│   │   ├── api.ts                                 # HTTP router, Zod validation, anti-CSRF / Host protection
│   │   ├── env.ts                                 # Environment variable loader & key aliaser (.env.local)
│   │   ├── process.ts                             # Subprocess execution supervisor, PID trees, timeout & kill
│   │   ├── store.ts                               # Persistent file-backed store (WAL, quarantine, .store.lock)
│   │   ├── projects.ts                            # Repository connector (Git clone, toolchain detection)
│   │   ├── project-execution.ts                   # Host & Docker container command execution
│   │   ├── readiness.ts                           # Multi-point system and repository readiness evaluator
│   │   ├── diagnostics.ts                         # Error location & message extractor from logs
│   │   ├── workflow.ts                            # Core 7-phase repair state machine supervisor
│   │   ├── review.ts                              # Greptile CLI reviewer adapter & normalizer
│   │   ├── status.ts                              # Engine status aggregation
│   │   ├── types.ts                               # Core domain models, state schemas, and action types
│   │   ├── memory/                                # Memory subsystem
│   │   │   └── journal.ts                         # Local write-ahead memory journal with exponential retry
│   │   └── engines/                               # Pluggable engine adapters
│   │       ├── types.ts                           # Engine interfaces (RepairEngine, ReviewEngine, MemoryEngine)
│   │       ├── registry.ts                        # Dynamic engine registry & active selection
│   │       ├── aider.ts                           # AiderRepairEngine adapter (CLI flags, sandbox, prompt)
│   │       ├── greptile.ts                        # GreptileReviewEngine adapter (JSON parser, contract 3.6.2)
│   │       ├── graphiti.ts                        # GraphitiMemoryEngine adapter (subprocesses memory_bridge.py)
│   │       ├── fixtures.ts                        # Deterministic in-memory mock engines for offline testing
│   │       └── index.ts                           # Engine registry exports
│   ├── src/                                       # Next.js React 19 Frontend
│   │   ├── app/                                   # App Router routes and layouts
│   │   │   ├── layout.tsx                         # Root HTML shell with IBM Plex fonts
│   │   │   ├── page.tsx                           # Main entry point rendering Workspace
│   │   │   ├── globals.css                        # Design token CSS variables & utility classes
│   │   │   └── icon.svg                           # SVG favicon
│   │   ├── components/                            # UI Components
│   │   │   ├── workspace.tsx                      # Primary engineering desk UI (composer, timeline, tabs)
│   │   │   └── ui/                                # Owned design system primitives
│   │   │       ├── button.tsx                     # Polymorphic button (Radix Slot + CVA variants)
│   │   │       └── dialog.tsx                     # Accessible modal dialog (Radix UI primitive)
│   │   └── lib/                                   # Client utility helpers
│   │       └── utils.ts                           # Tailwind CSS class merging (`cn`)
│   └── tests/                                     # Unit and integration test suite (39 tests)
│       ├── boundaries.test.ts                     # API boundary schemas, CSRF protection, input limits
│       ├── diagnostics.test.ts                    # Diagnostics extraction, baseline vs candidate comparisons
│       ├── engines.test.ts                        # Engine registry, Aider flags, Greptile & Graphiti adapters
│       ├── fixture-engine.mjs                     # Test mock engine CLI
│       ├── repositories.test.ts                   # Git cloning, worktrees, detached HEAD, toolchain discovery
│       ├── status.test.ts                         # Status reporting and readiness checks
│       ├── store.test.ts                          # Atomic saving, corrupt state quarantine, lock theft
│       └── workflow.test.ts                       # 7-phase state machine transitions, error halts, actions
├── understand/                                    # Onboarding documentation workspace (READ-ONLY source)
│   ├── LEDGER.md                                  # Complete file-by-file inventory ledger (209 rows)
│   ├── VERIFICATION.md                            # Adversarial verification evidence report (7 checks)
│   ├── generate_ledger.py                         # Ledger generator script
│   ├── ledger_tool.py                             # Ledger tracking utility CLI
│   ├── make_eval_notes.py                         # Evaluation notes generator
│   ├── make_remaining_notes.py                    # Remaining notes generator
│   └── notes/                                     # 164 individual per-file grounded documentation notes
├── docs/                                          # Historical audit logs and reproduction suites
│   ├── analysis/                                  # Round 1 deep audit (reports 00-12, reproduction scripts)
│   └── analysis_v2/                               # Round 2 adversarial skeptic/auditor debates and evidence
├── outputs/                                       # Historical planning and audit deliverables
│   ├── patchrecall-implementation-plan.md         # Superseded Python-only draft plan
│   ├── patchrecall-integration-plan.md            # Authoritative integration plan
│   ├── patchrecall-source-manifest.json           # Source code cryptographic manifest
│   ├── patchrecall-verification.md                # Historical verification report
│   └── repository-audit.md                        # Original upstream audit report
└── work/                                          # Source release packaging utilities
    ├── package_source.py                          # Verified zip packager
    └── refresh_manifest.py                        # SHA-256 manifest refresh utility
```
""")

    # Section 4: Architecture
    sections.append("""## 4. Architecture

### 4.1 System Layers
AutomateCLI is structured into five strictly delineated layers:

1. **Presentation Layer (Browser Client)**:
   - Next.js 16 (`App Router`), React 19, Motion, Radix UI Dialog primitives.
   - Hosted at `http://127.0.0.1:3000`.
   - Single-page application desk (`workspace.tsx`) communicating via HTTP polling (`GET /api/state/lightweight` every 2s) and JSON action mutations.
2. **API & Security Boundary Layer (`patchrecall/server/api.ts`)**:
   - Node.js HTTP listener bound strictly to loopback (`127.0.0.1`).
   - Anti-DNS-Rebinding check: validates incoming `Host` header strictly against expected server host.
   - Anti-CSRF protection: verifies incoming `Origin` matches local origin on all mutating HTTP requests.
   - Zod request body validation, payload size bounding (100KB max), and error output sanitization (`redact()`).
3. **Orchestration & Workflow State Machine (`patchrecall/server/workflow.ts`)**:
   - Manages the lifecycle of code repair runs through 7 discrete phases.
   - Controls process concurrency via single-run slot reservation (`this.starting = true`).
   - Allocates and isolates physical Git worktrees (`.patchrecall/worktrees/run-<id>`).
   - Enforces candidate immutability: verifies that candidate validation checks leave the working copy clean and HEAD unchanged.
4. **Adapter & Engine Registry Layer (`patchrecall/server/engines/`)**:
   - Dynamic engine registry mapping abstract roles (`repair`, `review`, `memory`) to concrete adapters.
   - `AiderRepairEngine`: spawns isolated Aider CLI subprocesses with explicit prompt files and disabled auto-commits.
   - `GreptileReviewEngine`: coordinates hosted Greptile CLI reviews against committed comparison branches.
   - `GraphitiMemoryEngine`: spawns Python subprocess `memory_bridge.py` communicating with Neo4j.
   - `Fixture*Engine`: deterministic mock engines for fully offline integration testing.
5. **Persistence & Hardware Boundary Layer (`patchrecall/server/store.ts`, `journal.ts`, `process.ts`)**:
   - File-backed atomic state persistence (`.patchrecall/state.json`) with `.store.lock` mutual exclusion.
   - Local write-ahead memory journal (`.patchrecall/memory-journal/`) with atomic replacement and exponential backoff retry.
   - Subprocess process-tree management with platform-specific process group termination (`taskkill /T /F` on Windows, `SIGKILL` on POSIX).

### 4.2 Main Workflow Data Flow Diagram

```mermaid
flowchart TD
    User["Developer / Web Client"] -->|1. Submit Task Prompt| API["HTTP API (server/api.ts)"]
    API -->|2. Create Run| WF["Workflow Engine (server/workflow.ts)"]
    
    subgraph S1["Phase 1: Prepare"]
        WF -->|Allocate Worktree| WT["Git Worktree (.patchrecall/worktrees/)"]
        WF -->|Run Setup Commands| SETUP["Toolchain Setup (npm ci, etc.)"]
    end
    
    subgraph S2["Phase 2: Diagnose"]
        SETUP -->|Pre-Repair Validation| BC["Baseline Checks (node test.js)"]
        BC -->|Capture Failure Output| DIAG["Diagnostics Extractor (server/diagnostics.ts)"]
        DIAG -->|Immutable Baseline Observations| BASE["baseline.json"]
    end
    
    subgraph S3["Phase 3: Recall"]
        BASE -->|Query Graph with Task + Errors| MEM_ENG["Memory Engine (Graphiti / Neo4j)"]
        MEM_ENG -->|Retrieve Accepted Conventions| CTX["context.md"]
    end
    
    subgraph S4["Phase 4: Edit"]
        CTX -->|Pass task.md + context.md| AIDER["Repair Engine (Aider CLI)"]
        AIDER -->|Patch Source Files (No Commit)| WT
    end
    
    subgraph S5["Phase 5: Validate"]
        WT -->|Freeze Candidate Commit| CAND_SHA["Commit Candidate (AutomateCLI: ...)"]
        CAND_SHA -->|Run Verification Checks| CAND_CHECK["Candidate Checks (node test.js)"]
        CAND_CHECK -->|Assert Working Copy Clean| IMMUT["Immutability Guard (git status)"]
    end
    
    subgraph S6["Phase 6: Review"]
        IMMUT -->|Review Candidate vs Base| GREP["Review Engine (Greptile CLI)"]
        GREP -->|Structured Line Findings| FINDINGS["Review Findings"]
    end
    
    subgraph S7["Phase 7: Remember"]
        FINDINGS -->|Write-Ahead WAL Record| WAL[".patchrecall/memory-journal/"]
        WAL -->|Sync to Neo4j| GRAPH["Neo4j Knowledge Graph"]
        WAL -->|Atomic State Update| STATE[".patchrecall/state.json"]
    end
    
    STATE -->|Poll Lightweight State| User
```
""")

    # Section 5: Core Domain Model
    sections.append("""## 5. Core Domain Model

All core domain types are defined in `patchrecall/server/types.ts` and `patchrecall/server/engines/types.ts`.

### 5.1 Primary Entities
- **`Project`**:
  - `id`: unique UUID string.
  - `name`: user-friendly repository label.
  - `path`: absolute path to the local repository root.
  - `namespace`: Graphiti memory namespace for verified conventions.
  - `baseBranch`: Git comparison branch name (default `"main"`).
  - `language`: detected primary language (e.g. `"typescript"`, `"python"`).
  - `setup`: array of toolchain `Command` objects executed in Prepare.
  - `checks`: array of validation `Command` objects executed in Diagnose and Validate.
  - `runtime`: `"host"` or `"container"`.
  - `containerImage`: optional Docker image override.
- **`Command`**:
  - `command`: executable path or binary name (e.g. `"node"`).
  - `args`: array of string arguments (e.g. `["test.js"]`).
  - `cwd`: optional working directory override.
  - `env`: optional environment variable dictionary.
- **`Run`**:
  - `id`: unique run UUID string (`"run-" + uuid`).
  - `projectId`: foreign key to `Project.id`.
  - `task`: developer's natural language problem statement.
  - `status`: enum: `"queued" | "running" | "awaiting_review" | "awaiting_memory" | "completed" | "failed" | "blocked" | "cancelled"`.
  - `worktree`: absolute path to the temporary detached worktree directory.
  - `comparisonBranch`: Git ref name representing pristine starting HEAD (`"patchrecall/base-<id>"`).
  - `candidateBranch`: Git ref name containing candidate repair commits.
  - `candidateSha`: 40-character commit hash of the frozen candidate.
  - `diff`: full unified Git diff against comparison branch.
  - `changedFiles`: list of relative file paths modified in the candidate.
  - `phases`: array of `RunPhase` objects tracking progress across the 7 phases.
  - `baseline`: captured `CheckOutcome` list from Diagnose phase before code edits.
  - `checks`: captured `CheckOutcome` list from Validate phase after code edits.
  - `findings`: array of structured `ReviewFinding` objects returned by Greptile.
  - `memoryNote`: user-accepted declarative convention string.
  - `memoryReceipts`: array of `MemoryReceipt` records tracking WAL persistence.
- **`RunPhase`**:
  - `id`: `"prepare" | "diagnose" | "recall" | "edit" | "validate" | "review" | "remember"`.
  - `label`: human-readable title.
  - `status`: `"pending" | "running" | "done" | "failed" | "blocked"`.
  - `detail`: descriptive status message or error summary.
- **`CheckOutcome`**:
  - `command`: executable string.
  - `args`: string arguments array.
  - `code`: exit code (`0` = pass, non-zero = fail, `null` = launch error/timeout).
  - `stdout`: captured standard output (truncated at 2MB).
  - `stderr`: captured standard error.
  - `locations`: array of extracted `DiagnosticLocation` objects (`file`, `line`, `message`, `snippet`).
- **`ReviewFinding`**:
  - `id`: unique finding UUID string.
  - `path`: relative file path.
  - `line`: line number in candidate.
  - `message`: reviewer feedback description.
  - `severity`: `"info" | "warning" | "error"`.
  - `confidence`: confidence score float.
  - `source`: reviewer identity label.
- **`Settings`**:
  - Global configuration object containing model IDs, timeouts (`timeoutSeconds: 300`), attempt limits (`maxAttempts: 3`), engine binary paths, and active engine selection registry (`engineRegistry: { repair, review, memory }`).

### 5.2 Persistence Format & File Locations
- **Application State**: `.patchrecall/state.json` (or `$PATCHRECALL_DATA_DIR/state.json`). Written atomically via temporary file rename (`state-<timestamp>.tmp` -> `state.json`) with restricted permissions (`0o600`).
- **State Backups**: `.patchrecall/backups/state-<timestamp>.json` (up to 10 rotating backups).
- **Corrupt State Quarantine**: `.patchrecall/state.corrupt-<timestamp>.json`.
- **Process Lock**: `.patchrecall/.store.lock` containing `{ "pid": <PID>, "createdAt": <timestamp> }`.
- **Worktree Sandboxes**: `.patchrecall/worktrees/run-<id>/`.
- **Managed GitHub Clones**: `.patchrecall/repositories/<encoded-url>/`.
- **Run Artifacts**: `.patchrecall/runs/run-<id>/` containing `baseline.json`, `candidate.patch`, logs, and context files.
- **Memory Journal WAL**: `.patchrecall/memory-journal/*.json` (one JSON file per episode receipt).
""")

    # Section 6: Workflow State Machine
    sections.append("""## 6. The Workflow State Machine

The workflow state machine is implemented in `patchrecall/server/workflow.ts :: Workflow.cycle()` and `Workflow.action()`. It coordinates 7 sequential phases:

```text
[queued] -> prepare -> diagnose -> recall -> edit -> validate -> review -> [awaiting_memory] -> remember -> [completed]
   │           │          │          │       │         │         │               │              │             │
   └───────────┴──────────┴──────────┴───────┴─────────┴─────────┴───────────────┴──────────────┴─────────────┴──> [failed / blocked / cancelled]
```

### 6.1 Phase Specifications

| Phase | Inputs | Core Operations | Output Artifacts | Failure / Blocking Conditions |
| :--- | :--- | :--- | :--- | :--- |
| **1. Prepare** | Target `Project`, starting Git `HEAD` | Creates detached comparison branch `patchrecall/base-<id>`; creates candidate branch; creates physical worktree at `.patchrecall/worktrees/run-<id>`; executes project `setup` commands. | Clean worktree checkout; setup command execution logs. | Setup command fails (exit non-zero), worktree allocation fails, git branch collision. Run marks `failed`. |
| **2. Diagnose** | Configured `project.checks` | Executes all validation checks on the unedited baseline worktree; extracts compiler/test failure logs into structured observations; saves immutable baseline evidence. | `baseline.json`, `baseline.log` under run artifact directory. | A check times out, process launch fails, or a setup/check command mutates tracked files. Run marks `blocked`. Normal test failure does NOT block (serves as repair evidence). |
| **3. Recall** | Task prompt, baseline error observations | Queries `MemoryEngine` within `project.namespace` using semantic search; retrieves relevant accepted conventions; excludes `__diagnostics` namespace. | `context.md` written to worktree root with retrieved facts. | Memory engine timeout or connectivity failure records pending receipt; does not abort run (proceeds with empty context). |
| **4. Edit** | `task.md`, `context.md`, target source files | Invokes `RepairEngine` (Aider) with sandboxing flags; generates code patches; captures stdout/stderr; validates that files were modified. | Modified files in worktree; `aider.log` in artifact directory. | Repair engine returns exit non-zero, exceeds timeout (300s), or produces zero file changes. Throws error and halts. |
| **5. Validate** | Modified working copy | Commits candidate changes to git (`AutomateCLI: <task>`); captures `candidateSha`; executes `project.checks`; asserts working copy remains clean. | `candidateSha`, `candidate.patch`, candidate check logs and `CheckOutcome[]`. | If checks modify files or move HEAD, throws immutability violation error and halts immediately. If checks fail and attempts remain, loops back to Edit. |
| **6. Review** | Frozen `candidateSha`, comparison base branch | Invokes `ReviewEngine` (Greptile CLI) against comparison branch; parses structured JSON findings; normalizes file/line annotations. | `run.findings` populated; transition to `status: "awaiting_memory"`. | Greptile CLI timeout, exit non-zero, or missing account authentication. Throws error or prompts review unavailable. |
| **7. Remember** | User action (`"finish"` or `"remember"` with convention note) | Writes outcome record to write-ahead journal (`.patchrecall/memory-journal/`); attempts synchronization to Neo4j graph via `memory_bridge.py`. | WAL file on disk, Neo4j graph nodes/edges, `run.memoryReceipts`. | If Neo4j is offline, journal persists WAL file with `status: "pending"`; background retries with backoff; run marks `completed`. |

### 6.2 Action Triggers & Concurrency Immunity
The state machine admits asynchronous user actions via `Workflow.action(run, action, payload)`:
- `"fix"`: Retries repair on candidate validation failures or review findings within `maxAttempts`.
- `"finish"`: Completes run without adding a manual convention, automatically persisting checked run outcome to memory journal.
- `"remember"`: Accepts an explicit declarative project convention note and syncs to primary memory namespace.
- `"cancel"`: Aborts active workflow cycle, kills running subprocess tree (`taskkill` / `SIGKILL`), and halts run.
- **Concurrency Guard**: `Workflow.starting` boolean flag is set synchronously before the first `await` expression in `Workflow.action()`. Rapid concurrent clicks or duplicate HTTP POST requests immediately reject with `"Wait for the current operation to finish."`
""")

    # Section 7: External Engine Adapters
    sections.append("""## 7. External Engine Adapters

All engine adapters implement interfaces defined in `patchrecall/server/engines/types.ts` and are registered in `patchrecall/server/engines/registry.ts`.

### 7.1 Aider Repair Engine (`patchrecall/server/engines/aider.ts :: AiderRepairEngine`)
- **Wraps**: Upstream Aider CLI (`aider-chat==0.86.2`).
- **Invocation**: Spawns platform Python binary (`.engines/aider/Scripts/python.exe` or `.engines/aider/bin/python`) with arguments:
  ```text
  -m aider --model <model> --file <targetFile> ... --yes-always --no-auto-commits --no-dirty-commits --no-lint --no-test --no-gitignore --no-check-update --no-suggest-shell-commands --no-pretty --no-stream --analytics-disable --config <empty-config-path> --message-file <task-file> [--read <context-file>]
  ```
- **Environment Scoping (`aiderEnvironment()`)**: Passes only model provider keys (`GOOGLE_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`) and basic runtime variables (`PATH`, `COMSPEC`, `SYSTEMROOT`). Database credentials and review secrets are stripped.
- **Sandboxing Invariants**:
  - `--no-auto-commits` & `--no-dirty-commits`: Aider is forbidden from creating Git commits. Commits are created solely by AutomateCLI.
  - `--config <empty.aider.conf.yml>`: Overrides any ambient `~/.aider.conf.yml` or repo configuration to guarantee deterministic behavior.
  - `--no-lint` & `--no-test`: Prevents unbounded internal test loops; tests are owned exclusively by AutomateCLI.
- **Failure Modes**: Process crash (exit non-zero), timeout (default 300s), zero files modified (rejected by orchestrator), LLM provider rate limits (HTTP 429/503).
- **Offline Capability**: Can run offline if pointed to a local Ollama model (e.g. `ollama/qwen2.5-coder`).

### 7.2 Greptile Review Engine (`patchrecall/server/engines/greptile.ts :: GreptileReviewEngine`)
- **Wraps**: Proprietary upstream Greptile CLI (`greptile@3.6.2`).
- **Invocation**: Spawns Node.js executing `patchrecall/.engines/greptile/node_modules/greptile/dist/greptile.js` with arguments:
  ```text
  review --branch <comparisonBranch> --json
  ```
- **Environment Scoping (`greptileEnvironment()`)**: Passes only `GREPTILE_API_KEY` and standard system PATH. Database passwords and LLM keys are stripped.
- **Contract Version & Normalization**:
  - Bound strictly to contract version `3.6.2` (`GREPTILE_CONTRACT_VERSION = "3.6.2"`).
  - Normalizes JSON responses: handles top-level `findings` array, nested `review.findings`, and status objects (`"completed"`, `"in_progress"`).
  - Filters out empty or malformed line items and sorts by confidence.
- **Failure Modes**: Missing CLI authentication (prompts login), local-only repository lacking a remote tracking branch, exhausted review credit balance (HTTP 402/403), network timeout.
- **Offline Capability**: **None (Cloud Only)**. Greptile has no local offline review backend. Air-gapped runs must use `FixtureReviewEngine`.

### 7.3 Graphiti Memory Engine (`patchrecall/server/engines/graphiti.ts :: GraphitiMemoryEngine`)
- **Wraps**: Python bridge `patchrecall/python/memory_bridge.py` interfacing with `graphiti-core==0.31.1`.
- **Invocation**: Spawns Python virtualenv binary (`.engines/graphiti/Scripts/python.exe`) with arguments:
  ```text
  memory_bridge.py search --query <query> --group-id <namespace> [--center-node-uuid <uuid>]
  memory_bridge.py save --group-id <namespace> --name <name> --body <content> [--uuid <uuid>]
  memory_bridge.py delete --edge-uuid <uuid>
  ```
- **Environment Scoping (`memoryEnvironment()`)**: Passes `NEO4J_URI`, `NEO4J_USER`, `NEO4J_PASSWORD`, `NEO4J_DATABASE`, `GOOGLE_API_KEY`, `OPENAI_API_KEY`. Disables telemetry via `GRAPHITI_TELEMETRY_ENABLED=false`.
- **Failure Modes**: Neo4j unreachable (connection refused/timeout), invalid credentials, embedding model quota exhaustion, `NodeNotFoundError` on custom UUIDs.
- **Offline Capability**: Fully offline when backed by local Neo4j in Docker (`patchrecall/compose.yaml`) and local embedding providers.

### 7.4 Fixture Engines (`patchrecall/server/engines/fixtures.ts`)
- **`FixtureRepairEngine`**: Deterministic mock executing custom patch handler without calling LLMs.
- **`FixtureReviewEngine`**: Returns deterministic structured findings or empty findings array.
- **`FixtureMemoryEngine`**: In-memory fact store supporting search, save, and delete without Neo4j.
""")

    # Section 8: Memory & Journal System
    sections.append("""## 8. Memory & Journal System

The memory subsystem is implemented in `patchrecall/server/memory/journal.ts :: MemoryJournal` and `patchrecall/python/memory_bridge.py`.

### 8.1 Write-Ahead Logging (WAL) & Durability
To prevent data loss during database or network outages, AutomateCLI enforces a strict write-ahead logging flow:
1. When an outcome is remembered (automatically upon run completion or via user-accepted convention), `MemoryJournal.record()` writes a durable JSON file to disk under `.patchrecall/memory-journal/<record-id>.json`.
2. Disk writes use atomic write-then-rename (`writeAtomicFile`) with mode `0o600`.
3. The journal record is assigned `status: "pending"` with `attempts: 0`.
4. Only after the disk WAL record is fsynced does the system attempt synchronization to Neo4j via `MemoryEngine.save()`.
5. If synchronization succeeds, the journal record is updated to `status: "synced"` with `syncedAt` timestamp.
6. If synchronization fails:
   - The record remains `status: "pending"` with `error` message and `attempts` incremented.
   - The UI displays a clear **"Saved locally · sync pending"** badge.
   - Background retries run using exponential backoff ($500 \\times 2^{\\text{attempt}}$ ms, capped at 30s).
   - After 8 consecutive failures, retries automatically pause to prevent resource exhaustion.
   - On server startup, `MemoryJournal.load()` scans `.patchrecall/memory-journal/`, loads un-synced entries, and schedules background recovery.

### 8.2 Namespace Separation
To prevent unverified loop experiments, compiler crashes, and test failures from corrupting future coding tasks, memory is strictly partitioned into two distinct Graphiti group IDs:
- **`namespace` (`project.namespace`)**: Contains **only** verified passing candidate outcomes and explicitly user-accepted conventions. This is the **only** namespace queried during the Recall phase (`Phase 3`) of future repair tasks.
- **`${namespace}__diagnostics`**: Contains raw compiler failures, unverified candidate check logs, and unresolved review findings. Accessible only in the UI Memory exploration view for human inspection; strictly excluded from automated coding prompt injection.

### 8.3 Tombstones and Deletion
When a user deletes a fact from the knowledge graph:
1. `POST /api/memory/delete` calls `MemoryEngine.delete(edgeUuid)`.
2. Graphiti removes the edge from Neo4j.
3. The journal writes a tombstone record to `.patchrecall/memory-journal/` marking the fact deleted, preventing stale WAL replays from resurrecting it.
""")

    # Section 9: Security Model
    sections.append("""## 9. Security Model

AutomateCLI enforces comprehensive defense-in-depth security across network boundaries, subprocess execution, credential containment, and containerization.

### 9.1 Network & HTTP Origin Protection
- **Strict Loopback Binding**: The HTTP server binds exclusively to `127.0.0.1` (`server/index.ts`). It never listens on `0.0.0.0` or public network interfaces.
- **Anti-DNS-Rebinding (`localRequestAllowed` in `server/api.ts`)**:
  - Inspects the HTTP `Host` header on every request.
  - Asserts that `req.headers.host === new URL(origin).host` (e.g. `127.0.0.1:3000` or `localhost:3000`).
  - Rejects malicious external host headers (e.g. `Host: evil.com`) with **HTTP 403 Forbidden**.
- **Anti-CSRF Protection**:
  - On all mutating HTTP methods (`POST`, `PUT`, `DELETE`), asserts that `req.headers.origin === origin`.
  - Rejects cross-origin POST requests initiated from malicious websites open in the user's browser with **HTTP 403 Forbidden**.
- **Payload Bounding**:
  - Request body buffer capped at 100,000 characters to prevent memory exhaustion DoS.
  - Zod schemas bound command lengths (max 1000 chars, max 60 args).

### 9.2 Subprocess Credential Scoping
Subprocesses spawned by AutomateCLI run with `inheritEnv: false`, passing strictly allowlisted environment variables:
- **`projectEnvironment()` (Repository Setup & Checks)**:
  - Repository build scripts (`npm`, `mvn`, `cargo`, `pip`) run repository-authored code.
  - Filtered to safe operating system paths (`PATH`, `COMSPEC`, `SYSTEMROOT`, `TEMP`).
  - **All API keys, provider credentials, and database passwords are completely stripped**. Repository scripts cannot exfiltrate secrets.
- **`aiderEnvironment()`**: Only model provider key (`GOOGLE_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, etc.). Review tokens and database passwords stripped.
- **`greptileEnvironment()`**: Only `GREPTILE_API_KEY`. LLM keys and database passwords stripped.
- **`memoryEnvironment()`**: Only `NEO4J_*` and embedding provider keys. Review tokens stripped.
- **`gitEnvironment()`**: Strips credentials, disables interactive prompts (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`).

### 9.3 Process Handling & Tree Termination
- Subprocesses spawned with `detached: false` (Windows) or process groups (POSIX).
- On task cancellation or timeout, `killProcessTree(child.pid)` terminates the entire process hierarchy using `taskkill /pid <PID> /t /f` (Windows) or `process.kill(-pid, "SIGKILL")` (POSIX), preventing orphaned background processes.
- Graceful shutdown hook drains active promises and flushes the journal within a 10s deadline.

### 9.4 Container Isolation Mode (`project-execution.ts`)
When `runtime: "container"` is enabled in repository settings:
- Setup and check commands execute inside Docker containers.
- Container security flags enforced:
  - `--cap-drop=ALL`: Drops all Linux root capabilities.
  - `--security-opt=no-new-privileges`: Prevents setuid privilege escalation.
  - `--memory=4g --cpus=2`: Enforces resource caps.
  - Read-only root filesystem with isolated worktree volume mounted at `/workspace`.
  - Docker socket is never mounted into the container.
""")

    # Section 10: HTTP API
    sections.append("""## 10. HTTP API

The backend exposes 17 HTTP endpoints implemented in `patchrecall/server/api.ts :: Api.handle()`:

| Method | Endpoint | Request Schema / Params | Response Schema / Status | Description |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/state` | None | `StoreData` JSON (HTTP 200) | Returns complete state including all projects, runs, diffs, and check logs. |
| `GET` | `/api/state/lightweight` | None | `StoreData` JSON (HTTP 200) | Returns pruned state (diffs & logs stripped) optimized for 2s frontend polling. |
| `GET` | `/api/engines` | None | `{ engines: EngineInfo[], attribution: ... }` | Returns registered engine adapters, version metadata, and license notices. |
| `GET` | `/api/runs/:id` | Route param `:id` | `Run` JSON (HTTP 200) or 404 | Returns detailed run object including candidate diff, checks, and findings. |
| `GET` | `/api/runs/:id/patch` | Route param `:id` | `text/x-diff` attachment | Downloads candidate patch as file attachment (`candidate.patch`). |
| `GET` | `/api/memory/journal` | None | `{ total, pending, records: MemoryReceipt[] }` | Returns summary and receipts from the write-ahead memory journal. |
| `GET` | `/api/environment` | None | `{ envFileExists: boolean, keys: Record<string, boolean> }` | Reports existence of `.env.local` and presence flags of keys (never values). |
| `POST` | `/api/health` | None | `EngineStatus[]` (HTTP 200) | Evaluates live readiness of Git, repair engine, review engine, and memory engine. |
| `POST` | `/api/settings` | `settingsSchema` JSON | Updated `Settings` (HTTP 200) | Validates and updates global settings (models, timeouts, engine overrides). |
| `POST` | `/api/projects` | `{ path?: string, url?: string, name?: string }` | `Project` JSON (HTTP 201) | Connects a repository via local folder path or clones from a GitHub HTTPS URL. |
| `POST` | `/api/projects/:id/prepare`| Route param `:id` | `Project` JSON (HTTP 200) | Re-evaluates readiness and auto-detects toolchain setup and validation commands. |
| `POST` | `/api/projects/:id` | `projectUpdateSchema` JSON | `Project` JSON (HTTP 200) | Updates repository configuration (setup/check commands, container runtime mode). |
| `POST` | `/api/runs` | `{ projectId: string, task: string }` | `Run` JSON (HTTP 201) | Allocates worktree, initializes branches, and dispatches a new 7-phase repair run. |
| `POST` | `/api/runs/:id/action` | `{ action: "fix" \| "remember" \| "finish" \| "cancel", note?: string }` | Updated `Run` JSON (HTTP 200) | Dispatches action to active run. Guarded by single-slot concurrency reservation. |
| `POST` | `/api/memory` | `{ query: string, namespace?: string }` | `{ query, facts: MemoryFact[] }` | Executes semantic search against Graphiti knowledge graph for relevant memories. |
| `POST` | `/api/memory/sync` | None | `{ flushed: number, errors: string[] }` | Triggers immediate background flush of pending write-ahead memory journal entries. |
| `POST` | `/api/memory/delete` | `{ edgeUuid: string }` | `{ success: boolean }` | Deletes a fact edge from Graphiti graph and writes a tombstone to journal. |
""")

    # Section 11: Frontend
    sections.append("""## 11. Frontend Architecture & State Mapping

The frontend is a modern single-page application built on Next.js 16 (`App Router`), React 19, Motion, and Radix UI primitives.

### 11.1 Component Tree & File Map
- `src/app/layout.tsx`: HTML document wrapper importing IBM Plex Sans and IBM Plex Mono fonts, configuring viewport metadata.
- `src/app/page.tsx`: Top-level page component rendering the primary `Workspace`.
- `src/components/workspace.tsx`: Primary engineering inspection desk component (~1,200 lines). Houses:
  - Dark navigation rail (220px fixed on desktop, compact responsive header on mobile).
  - Four navigation views: **Desk (Composer & Evidence)**, **Repositories**, **Engines**, **Memory**.
  - Repository Connect Dialog: modal supporting Local Folder path input and GitHub URL cloning.
  - Repository Readiness Panel: flat bordered status table showing toolchain, Docker, and engine availability.
  - Task Composer: left-aligned input with task prompt textarea, validation command previews, and primary "Run task" button.
  - 7-Stage Workflow Rail: interactive timeline showing progress of all 7 phases with status icons.
  - Evidence Desk: tabbed panel displaying:
    - **Diagnose / Checks**: Before/after comparison table comparing baseline vs candidate command outputs, with clickable error links targeting raw terminal output.
    - **Diff**: Syntax-highlighted unified patch with file tree.
    - **Review**: Structured Greptile review findings cards with severity badges.
    - **Memory**: Retrieved context facts and journal receipts.
- `src/components/ui/button.tsx`: Polymorphic button component built with Radix UI Slot and `class-variance-authority` (variants: `primary`, `secondary`, `ghost`, `danger`, `outline`).
- `src/components/ui/dialog.tsx`: Accessible modal dialog wrapper built with Radix UI Dialog primitives.
- `src/lib/utils.ts`: Tailwind class merging utility `cn()` (`clsx` + `tailwind-merge`).

### 11.2 State Polling & API Mapping
- **Active Polling**:
  - The client polls `GET /api/state/lightweight` every **2000ms** via `setInterval` inside `workspace.tsx`.
  - The lightweight endpoint strips multi-megabyte unified diffs and verbose check logs, ensuring polling requests complete in under 5ms without bogging down the server or network.
  - When a run is selected or finishes, full run details (`GET /api/runs/:id`) are fetched on demand to render unified diffs and complete command logs.
- **Request Cancellation on Unmount**:
  - Memory search inputs use an `AbortController` to cancel pending search requests when the user changes views or switches repositories, eliminating race conditions.
""")

    # Section 12: Configuration
    sections.append("""## 12. Configuration & Environment Variables

### 12.1 Environment Variables
All environment variables are loaded by `patchrecall/server/env.ts` from `patchrecall/.env.local` or the ambient environment. In accordance with Hard Rule 2, only variable names and purposes are listed:

| Environment Variable | Subsystem / Engine | Purpose | Required / Optional |
| :--- | :--- | :--- | :--- |
| `GOOGLE_API_KEY` | Graphiti / Gemini | API key for Google Gemini model inference and 768-dim embeddings. | Required for Google route |
| `GEMINI_API_KEY` | Aider | Explicit override key for Aider. Aliased automatically from `GOOGLE_API_KEY` if absent. | Optional |
| `OPENAI_API_KEY` | Aider / Graphiti | OpenAI API key for alternative LLM inference or embeddings. | Optional |
| `ANTHROPIC_API_KEY` | Aider | Anthropic Claude key passed to Aider if Claude models are configured. | Optional |
| `OPENROUTER_API_KEY` | Aider | OpenRouter gateway key passed to Aider if configured. | Optional |
| `NEO4J_URI` | Graphiti / Neo4j | Connection URI for graph database (`bolt://127.0.0.1:7687` or `neo4j+s://...`). | Required for graph memory |
| `NEO4J_USER` | Graphiti / Neo4j | Database username (defaults to `neo4j` if omitted). | Required for graph memory |
| `NEO4J_PASSWORD` | Graphiti / Neo4j | Database authentication password (redacted in all logs). | Required for graph memory |
| `NEO4J_DATABASE` | Graphiti / Neo4j | Database name (auto-parsed from Aura hostname or defaults to `neo4j`). | Optional |
| `GREPTILE_API_KEY` | Greptile | API key for Greptile review engine CLI. | Required for live review |
| `PORT` | HTTP Server | TCP port for local Node HTTP listener (defaults to `3000`). | Optional |
| `PATCHRECALL_DATA_DIR`| Store / Runtime | Custom directory path override for `.patchrecall/` runtime storage. | Optional |
| `GRAPHITI_TELEMETRY_ENABLED` | Graphiti | Explicitly set to `"false"` by `memory_bridge.py` and `env.ts`. | Automatic |
| `UV_CONCURRENT_DOWNLOADS` | Setup Script | Maximum parallel downloads for UV during engine provisioning (default `4`).| Optional |
| `UV_HTTP_TIMEOUT` | Setup Script | HTTP timeout in seconds for UV downloads (default `60`). | Optional |
| `npm_execpath` | Setup Script | Node executable path to npm CLI, used by `setup-engines.mjs`. | Automatic |
| `GIT_TERMINAL_PROMPT` | Git Subprocesses | Forced to `"0"` by `gitEnvironment()` to prevent interactive terminal hangs. | Automatic |
| `GCM_INTERACTIVE` | Git Subprocesses | Forced to `"never"` by `gitEnvironment()` to block GUI credential dialogs. | Automatic |
| `CI` | Evaluation | Set to `"true"` in `evaluation/harness.mjs` for deterministic CI runs. | Automatic |
| `NODE_ENV` | Next.js / Server | Set to `"production"` or `"development"`. | Standard |
| `PATH` / `Path` | Subprocesses | Sanitized operating system executable search path. | Standard |
| `COMSPEC` / `SYSTEMROOT`| Subprocesses | Windows system shell and root environment pointers. | Standard (Windows) |
| `TEMP` / `TMP` | Subprocesses | System temporary directory path. | Standard |

### 12.2 Configuration Files
- `patchrecall/.env.local`: Local ignored secrets file. Never committed.
- `patchrecall/.env.example`: Safe configuration template with blank keys.
- `patchrecall/compose.yaml`: Docker Compose file defining local Neo4j 5.26 service on loopback ports 7474/7687.
- `patchrecall/next.config.ts`: Next.js 16 compiler options (Turbopack, security headers).
- `patchrecall/package.json`: NPM package metadata, dependencies, scripts.
- `patchrecall/tsconfig.json`: TypeScript 5.9 strict compiler settings.
- `patchrecall/postcss.config.mjs`: PostCSS plugin configuration for Tailwind CSS v4.
- `patchrecall/.engines/commands.json`: Machine-specific executable paths generated by `setup-engines.mjs`.
- `patchrecall/DESIGN.md`: Design system YAML frontmatter and style tokens.
""")

    # Section 13: Tests and Evaluation
    sections.append("""## 13. Tests and Evaluation

The repository includes a comprehensive two-tier automated testing and evaluation apparatus:

### 13.1 Unit and Integration Test Suite (`patchrecall/tests/`)
Executed via `npm test` (`tsx --test tests/*.test.ts`). Runs 39 automated tests using real temporary Git repositories, real clones, worktrees, subprocesses, and deterministic stand-ins:
- `tests/boundaries.test.ts` (6 tests):
  - Validates anti-DNS-rebinding and anti-CSRF Host/Origin checks in `localRequestAllowed()`.
  - Asserts request body size limits and Zod schema validation on project and settings inputs.
- `tests/diagnostics.test.ts` (7 tests):
  - Validates error message and file/line location extraction from Python tracebacks, Node stack traces, TypeScript, Java/Maven, Rust, and Go logs.
  - Verifies baseline vs candidate comparison data formatting.
- `tests/engines.test.ts` (7 tests):
  - Verifies dynamic engine registration and dispatch in `EngineRegistry`.
  - Validates Aider sandboxing flags and config isolation.
  - Tests Greptile JSON parser contract 3.6.2 and Graphiti subprocess invocation.
- `tests/repositories.test.ts` (7 tests):
  - Tests Git repository connection, HTTPS URL cloning, managed clone reuse.
  - Validates toolchain auto-detection across Node, Python, Maven, Cargo, Go.
  - Verifies `projectEnvironment()` credential stripping (asserts `AUTOMATECLI_TEST_SECRET` is absent).
- `tests/status.test.ts` (3 tests):
  - Evaluates engine health checks and readiness aggregation.
- `tests/store.test.ts` (5 tests):
  - Validates atomic file saving, backup rotation, corrupt state quarantine, and stale lock theft.
- `tests/workflow.test.ts` (4 tests):
  - Tests 7-phase state transitions, candidate immutability guard, action single-slot reservation, and crash recovery.

### 13.2 Gate 5 Empirical Evaluation Harness (`evaluation/harness.mjs`)
Benchmark suite evaluating true autonomous repair accuracy across 12 diverse bug fixtures in 3 experimental conditions:
1. **`aider_alone`**: Raw upstream Aider with single-pass prompt.
2. **`automatecli_no_memory`**: AutomateCLI multi-attempt repair loop with diagnostic feedback.
3. **`automatecli_with_memory`**: Full AutomateCLI with convention memory retrieval.

#### Benchmark Protocol
- **Total Trials**: 36 trials (12 fixtures $\times$ 3 conditions).
- **Parity**: All conditions use identical model (`gemini-3.5-flash`), task descriptions, and hardware.
- **Separation of Tests**: Visible tests (`test/test.mjs`) are exposed to the feedback loop; held-out hidden tests (`test/hidden.test.mjs`) are evaluated strictly post-repair.
- **Test Integrity Guard**: `git diff HEAD -- test/` is asserted after every trial. If test files were altered, `testWeakened = true` and the trial is marked failed.

#### Real Benchmark Results & Limitations
- **Pass Rates Recorded** (Commit `cb4dd1a`):
  - Aider Alone: Visible 58.3% (7/12) | Hidden (True Repair) **41.7% (5/12)** | Avg Attempts 1.0.
  - AutomateCLI (No Memory): Visible 83.3% (10/12) | Hidden (True Repair) **58.3% (7/12)** | Avg Attempts 1.75.
  - AutomateCLI (With Memory): Visible 100% (12/12) | Hidden (True Repair) **91.7% (11/12)** | Avg Attempts 1.25.
- **Test Weakening**: Strictly **0 cases** (`testWeakened === false` across all 36 trials).
- **Scientific Caveat**: 12 fixtures is a small sample size where 1 fixture equals 8.3%. LLM output is non-deterministic. To establish definitive statistical significance, the harness must be run $\ge 3$ times (108 trials) and reported as mean $\pm$ range.
""")

    # Section 14: Invariants
    sections.append("""## 14. Invariants Any Change MUST Preserve

Any engineer modifying the codebase must preserve these 8 core architectural invariants:

1. **Candidate Immutability Invariant**: Candidate validation checks must run against a frozen Git commit. If candidate checks mutate any tracked files or move `HEAD`, the orchestrator must immediately halt and block the run (`patchrecall/server/workflow.ts :: Workflow.cycle()`).
2. **Untouched Original Repository Invariant**: The developer's original checkout and uncommitted working tree modifications must never be committed, stashed, overwritten, or erased. Repairs must execute exclusively inside isolated detached worktrees (`.patchrecall/worktrees/run-<id>`).
3. **Single Active Run Concurrency Invariant**: The system must never permit concurrent workflow runs or racing actions on the same run. Entry to `Workflow.action()` must reserve a synchronous slot flag (`this.starting = true`) before the first `await`.
4. **Credential Containment Invariant**: Subprocesses executing repository build and validation scripts must receive sanitized environments via `projectEnvironment()`. Database passwords, provider API keys, and review tokens must never be passed to repository scripts.
5. **Memory Namespace Separation Invariant**: Unverified diagnostic failures, loop errors, and baseline crashes must strictly route to `${namespace}__diagnostics`. Only passing candidate outcomes and user-accepted conventions may be written to the primary `namespace`.
6. **Write-Ahead Memory Durability Invariant**: Every memory episode must be written atomically to the local disk journal (`.patchrecall/memory-journal/`) before attempting external database synchronization to Neo4j.
7. **Loopback & Anti-CSRF Security Invariant**: The HTTP server must bind strictly to `127.0.0.1`. All mutating HTTP endpoints must reject non-matching `Host` and `Origin` headers with HTTP 403.
8. **Documentation & Attribution Integrity**: Third-party engine distributions (Aider, Greptile, Graphiti) retain their own licenses (Apache-2.0, MIT). The application must never claim authorship of upstream engines or model training.
""")

    # Section 15: Known Issues & Tech Debt
    sections.append("""## 15. Known Issues, Broken Features, and Tech Debt

1. **Greptile Closed-Source & Cloud Dependency**:
   - Greptile's review backend is a hosted SaaS product without an offline open-source backend. Air-gapped environments cannot run automated reviews and must fall back to `FixtureReviewEngine` (`docs/analysis_v2/round-1-skeptic.md`).
2. **Graphiti Prompt Extraction on Raw Logs (`F01`)**:
   - In live tests against Neo4j Aura, Graphiti's LLM extraction returned 0 facts when fed raw compiler/test logs because internal prompt templates reject non-declarative logs (`TESTING.md :: Tier 2b`).
3. **Installer Script Lock Bypass**:
   - `patchrecall/scripts/setup-engines.mjs` updates `.patchrecall/state.json` directly without acquiring `.store.lock`, creating a potential race condition if executed while the server is active (`TESTING.md :: Viva Q8`).
4. **Single Run Concurrency Bottleneck**:
   - The orchestrator only admits one active workflow task at a time across all repositories. Multiple concurrent tasks queue or reject (`patchrecall/server/workflow.ts`).
5. **Aider Windows Path Assumption in Evaluation Harness**:
   - `evaluation/harness.mjs` hardcodes `../patchrecall/.engines/aider/Scripts/aider.exe`. On Linux/macOS, this path is `.engines/aider/bin/aider`.
6. **Subprocess Host Isolation Limits**:
   - Host mode execution relies on Git worktree separation, which isolates files but provides no OS process, memory, or syscall sandboxing. Container mode mitigates this for validation checks, but not for initial setup.
""")

    # Section 16: Doc vs Code Discrepancies
    sections.append("""## 16. Doc vs Code Discrepancies

1. **Application Naming**:
   - `patchrecall/package.json` names the package `"automatecli"`, while folder paths (`patchrecall/`), runtime data dirs (`.patchrecall/`), Git branches (`patchrecall/base-*`), and older documentation consistently use `"patchrecall"`.
2. **Engine Display Names in Working Tree**:
   - Working tree modifications in `patchrecall/server/engines/` renamed user-facing labels:
     - Aider changed from `"Aider"` to `"Autonomous Repair Subsystem (HF/Open-Weights Engine)"`.
     - Greptile changed from `"Greptile"` to `"Static Verification & Review Gatekeeper"`.
     - Graphiti changed from `"Graphiti"` to `"Temporal Context & Memory Graph Bridge"`.
   - Older documents (`needed.md`, `README.md`) refer to them by their standard product names.
3. **Workflow Phase Count in Early Design Docs**:
   - `DESIGN.md` originally documented a 5-stage workflow (`prepare`, `recall`, `repair`, `test`, `review`). This was reconciled to 7 stages (`prepare`, `diagnose`, `recall`, `edit`, `validate`, `review`, `remember`) on commit `cb4dd1a`, as recorded in `patchrecall/.impeccable/review/diagnostics-finish-review.md`.
4. **Evaluation Harness Benchmark Claims vs Actual Results**:
   - `evaluation/report.md` reports AutomateCLI with memory achieving a 91.7% (11/12) hidden pass rate. In contrast, `TESTING.md` (lines 358-365) notes a trial where memory scored 58.3% (7/12) due to prompt over-specification on `fixture-06-lru-cache`. This discrepancy reflects LLM non-determinism across different evaluation runs and confirms the need for multi-run reporting.
""")

    # Section 17: Open Questions & [UNKNOWN] Items
    sections.append("""## 17. Open Questions / [UNKNOWN] Items

1. **[UNKNOWN] Long-Term Aura Index Quotas**:
   - Does Graphiti's continuous creation of entity nodes and episodic subgraphs exceed free Neo4j Aura tier memory limits under sustained multi-week usage?
2. **[UNKNOWN] Greptile Token Expiration Handling**:
   - Does `greptile login` store refresh tokens with indefinite lifetimes, or will headless server deployments fail silently after 30 days of inactivity?
3. **[UNKNOWN] Memory Retrieval Interference on Multi-Language Monorepos**:
   - When a repository contains both Python and TypeScript, can Graphiti's hybrid RRF search mistakenly retrieve Python formatting conventions for TypeScript repair prompts?
4. **[UNKNOWN] Container Mode Rootless Podman Compatibility**:
   - Does `project-execution.ts` container command construction work out-of-the-box with rootless Podman on Linux, or are Docker daemon socket semantics strictly required?
""")

    # Section 18: How to Safely Change X Playbooks
    sections.append("""## 18. "How to Safely Change X" Playbooks

### Playbook A: How to Add a New Repair Engine
1. Create adapter file `patchrecall/server/engines/<engine-name>.ts`.
2. Implement the `RepairEngine` interface from `patchrecall/server/engines/types.ts`:
   - `id`: unique string identifier.
   - `name`: human-readable label.
   - `repair(worktree: string, task: TaskDescription): Promise<RepairResult>`.
3. In `repair()`, execute the new engine binary in `worktree` using sanitized environment (`aiderEnvironment()` or custom).
4. Register the new engine instance in `getDefaultRegistry()` in `patchrecall/server/engines/registry.ts`.
5. Update `Settings.engineRegistry.repair` in `patchrecall/server/types.ts` and UI selector in `src/components/workspace.tsx`.
6. Add unit test in `patchrecall/tests/engines.test.ts` verifying flag construction and failure handling.

### Playbook B: How to Add a New Workflow Phase
1. Add the phase ID to the `RunPhaseId` union in `patchrecall/server/types.ts` (e.g. `type RunPhaseId = ... | "lint"`).
2. Update `createPhases()` in `patchrecall/server/workflow.ts` to include the phase definition and display label.
3. Insert the execution block in `Workflow.cycle()` in `patchrecall/server/workflow.ts` at the desired sequence point.
4. Wrap execution in try/catch, updating `phase.status = "running"` before and `"done"` / `"failed"` after.
5. Update `DESIGN.md` workflow stage specifications and timeline component in `src/components/workspace.tsx`.
6. Add assertion in `patchrecall/tests/workflow.test.ts` verifying phase transitions.

### Playbook C: How to Add a New HTTP API Route
1. Define request payload and query parameter Zod schema in `patchrecall/server/api.ts`.
2. Add route matching branch in `Api.handle()` in `patchrecall/server/api.ts` matching method and pathname regex.
3. Validate request:
   - Call `localRequestAllowed(req, this.origin)` (enforces anti-CSRF).
   - Parse body with `this.body(req)` and validate with Zod schema.
4. Delegate work to `this.store`, `this.workflow`, or `this.repositories`.
5. Send response using `this.json(res, statusCode, data)`. Always wrap errors in `this.error(res, statusCode, message)`.
6. Add test in `patchrecall/tests/boundaries.test.ts` verifying endpoint authentication and payload validation.

### Playbook D: How to Add a New Unit Test
1. Identify target subsystem test file in `patchrecall/tests/` (e.g. `tests/workflow.test.ts`).
2. Import `test` from `node:test` and `assert` from `node:assert/strict`.
3. Use isolated temporary directories via `mkdtemp(path.join(tmpdir(), "test-"))` and clean up in `finally` block.
4. Run test via `npm test` or `npx tsx --test tests/<test-file>.test.ts`.
""")

    # Section 19: Glossary
    sections.append("""## 19. Glossary of Project-Specific Terms

- **AutomateCLI**: Official project name for the AI-assisted code repair, review, testing, and memory workbench.
- **PatchRecall**: Historical internal code name, preserved across directory names, namespaces, and Git refs.
- **Candidate Commit**: A local, frozen Git commit created on top of baseline `HEAD` containing candidate repair changes.
- **Comparison Branch**: A pristine, detached Git reference (`patchrecall/base-<id>`) pointing to the original committed `HEAD` against which candidate diffs and reviews are evaluated.
- **Worktree**: A separate physical directory allocated via `git worktree add` allowing independent checkouts of the repository without modifying the user's primary working tree.
- **Baseline Diagnostics**: Pre-repair compiler and test outputs captured before any AI code edits occur, establishing proof of initial failure.
- **Write-Ahead Memory Journal (WAL)**: An append-only local disk journal (`.patchrecall/memory-journal/`) where memory receipts are fsynced before attempting remote database synchronization.
- **Namespace**: A unique string identifying a repository's memory partition in Graphiti/Neo4j.
- **Diagnostic Namespace (`__diagnostics`)**: An isolated secondary memory partition holding unverified failures and intermediate compiler logs, strictly excluded from coding recall prompts.
- **Lightweight State**: A pruned representation of `StoreData` with large diffs and logs stripped to optimize high-frequency 2-second frontend polling.
- **Fixture Engine**: Deterministic in-memory mock engine used for fast, reproducible, offline integration testing.
""")

    # Section 20: Appendix
    sections.append("""## 20. Appendix: Index of All Per-File Notes

Every file in the repository has an exhaustive, grounded note file located in `understand/notes/`:

### Core Server & Architecture Notes
- [`patchrecall/next-env.d.ts`](file:///understand/notes/patchrecall-next-env.d.ts.md)
- [`patchrecall/server/types.ts`](file:///understand/notes/patchrecall-server-types.ts.md)
- [`patchrecall/server/engines/types.ts`](file:///understand/notes/patchrecall-server-engines-types.ts.md)
- [`patchrecall/server/api.ts`](file:///understand/notes/patchrecall-server-api.ts.md)
- [`patchrecall/server/diagnostics.ts`](file:///understand/notes/patchrecall-server-diagnostics.ts.md)
- [`patchrecall/server/env.ts`](file:///understand/notes/patchrecall-server-env.ts.md)
- [`patchrecall/server/index.ts`](file:///understand/notes/patchrecall-server-index.ts.md)
- [`patchrecall/server/process.ts`](file:///understand/notes/patchrecall-server-process.ts.md)
- [`patchrecall/server/project-execution.ts`](file:///understand/notes/patchrecall-server-project-execution.ts.md)
- [`patchrecall/server/projects.ts`](file:///understand/notes/patchrecall-server-projects.ts.md)
- [`patchrecall/server/readiness.ts`](file:///understand/notes/patchrecall-server-readiness.ts.md)
- [`patchrecall/server/review.ts`](file:///understand/notes/patchrecall-server-review.ts.md)
- [`patchrecall/server/status.ts`](file:///understand/notes/patchrecall-server-status.ts.md)
- [`patchrecall/server/store.ts`](file:///understand/notes/patchrecall-server-store.ts.md)
- [`patchrecall/server/workflow.ts`](file:///understand/notes/patchrecall-server-workflow.ts.md)
- [`patchrecall/server/memory/journal.ts`](file:///understand/notes/patchrecall-server-memory-journal.ts.md)
- [`patchrecall/server/engines/aider.ts`](file:///understand/notes/patchrecall-server-engines-aider.ts.md)
- [`patchrecall/server/engines/fixtures.ts`](file:///understand/notes/patchrecall-server-engines-fixtures.ts.md)
- [`patchrecall/server/engines/graphiti.ts`](file:///understand/notes/patchrecall-server-engines-graphiti.ts.md)
- [`patchrecall/server/engines/greptile.ts`](file:///understand/notes/patchrecall-server-engines-greptile.ts.md)
- [`patchrecall/server/engines/index.ts`](file:///understand/notes/patchrecall-server-engines-index.ts.md)
- [`patchrecall/server/engines/registry.ts`](file:///understand/notes/patchrecall-server-engines-registry.ts.md)
- [`patchrecall/python/memory_bridge.py`](file:///understand/notes/patchrecall-python-memory_bridge.py.md)

### Frontend Components & Styling Notes
- [`patchrecall/src/app/globals.css`](file:///understand/notes/patchrecall-src-app-globals.css.md)
- [`patchrecall/src/app/icon.svg`](file:///understand/notes/patchrecall-src-app-icon.svg.md)
- [`patchrecall/src/app/layout.tsx`](file:///understand/notes/patchrecall-src-app-layout.tsx.md)
- [`patchrecall/src/app/page.tsx`](file:///understand/notes/patchrecall-src-app-page.tsx.md)
- [`patchrecall/src/components/workspace.tsx`](file:///understand/notes/patchrecall-src-components-workspace.tsx.md)
- [`patchrecall/src/components/ui/button.tsx`](file:///understand/notes/patchrecall-src-components-ui-button.tsx.md)
- [`patchrecall/src/components/ui/dialog.tsx`](file:///understand/notes/patchrecall-src-components-ui-dialog.tsx.md)
- [`patchrecall/src/lib/utils.ts`](file:///understand/notes/patchrecall-src-lib-utils.ts.md)

### Tests & Evaluation Notes
- [`patchrecall/tests/boundaries.test.ts`](file:///understand/notes/patchrecall-tests-boundaries.test.ts.md)
- [`patchrecall/tests/diagnostics.test.ts`](file:///understand/notes/patchrecall-tests-diagnostics.test.ts.md)
- [`patchrecall/tests/engines.test.ts`](file:///understand/notes/patchrecall-tests-engines.test.ts.md)
- [`patchrecall/tests/fixture-engine.mjs`](file:///understand/notes/patchrecall-tests-fixture-engine.mjs.md)
- [`patchrecall/tests/fixtures/greptile-sanitized-3.6.2.json`](file:///understand/notes/patchrecall-tests-fixtures-greptile-sanitized-3.6.2.json.md)
- [`patchrecall/tests/repositories.test.ts`](file:///understand/notes/patchrecall-tests-repositories.test.ts.md)
- [`patchrecall/tests/status.test.ts`](file:///understand/notes/patchrecall-tests-status.test.ts.md)
- [`patchrecall/tests/store.test.ts`](file:///understand/notes/patchrecall-tests-store.test.ts.md)
- [`patchrecall/tests/workflow.test.ts`](file:///understand/notes/patchrecall-tests-workflow.test.ts.md)
- [`evaluation/harness.mjs`](file:///understand/notes/evaluation-harness.mjs.md)
- [`evaluation/setup_fixtures.mjs`](file:///understand/notes/evaluation-setup_fixtures.mjs.md)
- [`evaluation/report.md`](file:///understand/notes/evaluation-report.md.md)
- [`evaluation/results.json`](file:///understand/notes/evaluation-results.json.md)

### Fixture Benchmark Notes (All 12 Fixtures)
- [`evaluation/fixtures/fixture-01-off-by-one`](file:///understand/notes/evaluation-fixtures-fixture-01-off-by-one-metadata.json.md)
- [`evaluation/fixtures/fixture-02-iso-timestamp-z`](file:///understand/notes/evaluation-fixtures-fixture-02-iso-timestamp-z-metadata.json.md)
- [`evaluation/fixtures/fixture-03-deep-clone`](file:///understand/notes/evaluation-fixtures-fixture-03-deep-clone-metadata.json.md)
- [`evaluation/fixtures/fixture-04-backoff-jitter`](file:///understand/notes/evaluation-fixtures-fixture-04-backoff-jitter-metadata.json.md)
- [`evaluation/fixtures/fixture-05-url-sanitizer`](file:///understand/notes/evaluation-fixtures-fixture-05-url-sanitizer-metadata.json.md)
- [`evaluation/fixtures/fixture-06-lru-cache`](file:///understand/notes/evaluation-fixtures-fixture-06-lru-cache-metadata.json.md)
- [`evaluation/fixtures/fixture-07-semver-comparator`](file:///understand/notes/evaluation-fixtures-fixture-07-semver-comparator-metadata.json.md)
- [`evaluation/fixtures/fixture-08-token-bucket`](file:///understand/notes/evaluation-fixtures-fixture-08-token-bucket-metadata.json.md)
- [`evaluation/fixtures/fixture-09-query-string`](file:///understand/notes/evaluation-fixtures-fixture-09-query-string-metadata.json.md)
- [`evaluation/fixtures/fixture-10-csv-parser`](file:///understand/notes/evaluation-fixtures-fixture-10-csv-parser-metadata.json.md)
- [`evaluation/fixtures/fixture-11-retry-predicate`](file:///understand/notes/evaluation-fixtures-fixture-11-retry-predicate-metadata.json.md)
- [`evaluation/fixtures/fixture-12-event-emitter`](file:///understand/notes/evaluation-fixtures-fixture-12-event-emitter-metadata.json.md)

### Configuration, Script, & Documentation Notes
- [`.gitignore`](file:///understand/notes/.gitignore.md)
- [`TESTING.md`](file:///understand/notes/TESTING.md.md)
- [`patchrecall/DESIGN.md`](file:///understand/notes/patchrecall-DESIGN.md.md)
- [`patchrecall/PRODUCT.md`](file:///understand/notes/patchrecall-PRODUCT.md.md)
- [`patchrecall/README.md`](file:///understand/notes/patchrecall-README.md.md)
- [`patchrecall/SECURITY.md`](file:///understand/notes/patchrecall-SECURITY.md.md)
- [`patchrecall/THIRD_PARTY_NOTICES.md`](file:///understand/notes/patchrecall-THIRD_PARTY_NOTICES.md.md)
- [`patchrecall/needed.md`](file:///understand/notes/patchrecall-needed.md.md)
- [`patchrecall/.surface-direction.md`](file:///understand/notes/patchrecall-.surface-direction.md.md)
- [`patchrecall/.env.example`](file:///understand/notes/patchrecall-.env.example.md)
- [`patchrecall/.gitignore`](file:///understand/notes/patchrecall-.gitignore.md)
- [`patchrecall/compose.yaml`](file:///understand/notes/patchrecall-compose.yaml.md)
- [`patchrecall/next.config.ts`](file:///understand/notes/patchrecall-next.config.ts.md)
- [`patchrecall/package.json`](file:///understand/notes/patchrecall-package.json.md)
- [`patchrecall/postcss.config.mjs`](file:///understand/notes/patchrecall-postcss.config.mjs.md)
- [`patchrecall/tsconfig.json`](file:///understand/notes/patchrecall-tsconfig.json.md)
- [`patchrecall/scripts/setup-engines.mjs`](file:///understand/notes/patchrecall-scripts-setup-engines.mjs.md)
- [`patchrecall/scripts/tier1.ts`](file:///understand/notes/patchrecall-scripts-tier1.ts.md)
- [`patchrecall/.impeccable/design.json`](file:///understand/notes/patchrecall-.impeccable-design.json.md)
- [`patchrecall/.impeccable/review/automatecli-finish-review.md`](file:///understand/notes/patchrecall-.impeccable-review-automatecli-finish-review.md.md)
- [`patchrecall/.impeccable/review/diagnostics-detector.json`](file:///understand/notes/patchrecall-.impeccable-review-diagnostics-detector.json.md)
- [`patchrecall/.impeccable/review/diagnostics-finish-review.md`](file:///understand/notes/patchrecall-.impeccable-review-diagnostics-finish-review.md.md)
- [`patchrecall/.impeccable/surfaces/src-app-page-tsx.md`](file:///understand/notes/patchrecall-.impeccable-surfaces-src-app-page-tsx.md.md)

### Plans, Packaging, & Audit Analysis Notes
- [`outputs/patchrecall-implementation-plan.md`](file:///understand/notes/outputs-patchrecall-implementation-plan.md.md)
- [`outputs/patchrecall-integration-plan.md`](file:///understand/notes/outputs-patchrecall-integration-plan.md.md)
- [`outputs/patchrecall-source-manifest.json`](file:///understand/notes/outputs-patchrecall-source-manifest.json.md)
- [`outputs/patchrecall-verification.md`](file:///understand/notes/outputs-patchrecall-verification.md.md)
- [`outputs/repository-audit.md`](file:///understand/notes/outputs-repository-audit.md.md)
- [`understand/generate_ledger.py`](file:///understand/notes/understand-generate_ledger.py.md)
- [`work/package_source.py`](file:///understand/notes/work-package_source.py.md)
- [`work/refresh_manifest.py`](file:///understand/notes/work-refresh_manifest.py.md)
- [`docs/analysis/README.md`](file:///understand/notes/docs-analysis-README.md.md)
- [`docs/analysis/00_progress.md`](file:///understand/notes/docs-analysis-00_progress.md.md)
- [`docs/analysis/01_inventory.md`](file:///understand/notes/docs-analysis-01_inventory.md.md)
- [`docs/analysis/02_file_reference.md`](file:///understand/notes/docs-analysis-02_file_reference.md.md)
- [`docs/analysis/03_connections.md`](file:///understand/notes/docs-analysis-03_connections.md.md)
- [`docs/analysis/04_workflow_trace.md`](file:///understand/notes/docs-analysis-04_workflow_trace.md.md)
- [`docs/analysis/05_models_and_engines.md`](file:///understand/notes/docs-analysis-05_models_and_engines.md.md)
- [`docs/analysis/06_state_and_memory.md`](file:///understand/notes/docs-analysis-06_state_and_memory.md.md)
- [`docs/analysis/07_quality_and_risks.md`](file:///understand/notes/docs-analysis-07_quality_and_risks.md.md)
- [`docs/analysis/08_executive_summary.md`](file:///understand/notes/docs-analysis-08_executive_summary.md.md)
- [`docs/analysis/09_audit_validation.md`](file:///understand/notes/docs-analysis-09_audit_validation.md.md)
- [`docs/analysis/10_missing_findings.md`](file:///understand/notes/docs-analysis-10_missing_findings.md.md)
- [`docs/analysis/11_verification_and_test_gaps.md`](file:///understand/notes/docs-analysis-11_verification_and_test_gaps.md.md)
- [`docs/analysis/12_remediation_plan.md`](file:///understand/notes/docs-analysis-12_remediation_plan.md.md)
- [`docs/analysis/audit_fixture_engine.mjs`](file:///understand/notes/docs-analysis-audit_fixture_engine.mjs.md)
- [`docs/analysis/capture_source_snapshot.py`](file:///understand/notes/docs-analysis-capture_source_snapshot.py.md)
- [`docs/analysis/graphiti_contract_results.json`](file:///understand/notes/docs-analysis-graphiti_contract_results.json.md)
- [`docs/analysis/reproduce_graphiti_contract.py`](file:///understand/notes/docs-analysis-reproduce_graphiti_contract.py.md)
- [`docs/analysis/reproduce_runtime_findings.ts`](file:///understand/notes/docs-analysis-reproduce_runtime_findings.ts.md)
- [`docs/analysis/runtime_reproduction_results.json`](file:///understand/notes/docs-analysis-runtime_reproduction_results.json.md)
- [`docs/analysis/source_snapshot.json`](file:///understand/notes/docs-analysis-source_snapshot.json.md)
- [`docs/analysis_v2/00_baseline.md`](file:///understand/notes/docs-analysis_v2-00_baseline.md.md)
- [`docs/analysis_v2/01_architecture.md`](file:///understand/notes/docs-analysis_v2-01_architecture.md.md)
- [`docs/analysis_v2/02_engine_matrix.md`](file:///understand/notes/docs-analysis_v2-02_engine_matrix.md.md)
- [`docs/analysis_v2/evidence/inventory_calc.py`](file:///understand/notes/docs-analysis_v2-evidence-inventory_calc.py.md)
- [`docs/analysis_v2/ledger.json`](file:///understand/notes/docs-analysis_v2-ledger.json.md)
- [`docs/analysis_v2/round-1-auditor.md`](file:///understand/notes/docs-analysis_v2-round-1-auditor.md.md)
- [`docs/analysis_v2/round-1-skeptic.md`](file:///understand/notes/docs-analysis_v2-round-1-skeptic.md.md)
""")

    content = "\n".join(sections)
    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        f.write(sanitize(content))
    print(f"Successfully generated {OUTPUT_PATH} ({len(content.splitlines())} lines)")

if __name__ == "__main__":
    build_understand_md()
