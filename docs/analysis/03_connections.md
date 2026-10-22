# Phase 3: System Connections, Call Chains & Data Flow

This document details the inter-module dependency topology, runtime invocation chains, end-to-end data lifecycle, and the Node.js <-> Python IPC bridge specification.

---

## 1. Module Dependency Graph

```mermaid
graph TD
    subgraph UI ["Frontend UI (Browser / React 19)"]
        Page["src/app/page.tsx"] --> Workspace["src/components/workspace.tsx"]
        Workspace --> UIComponents["src/components/ui/button.tsx<br/>src/components/ui/dialog.tsx"]
        Workspace --> DiagnosticsHelper["server/diagnostics.ts<br/>(checkLabel, checkPassed)"]
        UIComponents --> LibUtils["src/lib/utils.ts"]
    end

    subgraph ServerEntry ["Server Runtime & Entry"]
        Index["server/index.ts"] --> API["server/api.ts"]
        Index --> Store["server/store.ts"]
    end

    subgraph Orchestration ["Orchestration & Workflow"]
        API --> Workflow["server/workflow.ts"]
        API --> Readiness["server/readiness.ts"]
        API --> Projects["server/projects.ts"]
        Workflow --> MemoryJournal["server/memory-journal.ts"]
        Workflow --> ProjectExec["server/project-execution.ts"]
        Workflow --> Diagnostics["server/diagnostics.ts"]
        Workflow --> Review["server/review.ts"]
        Workflow --> Memory["server/memory.ts"]
        Workflow --> Process["server/process.ts"]
        Readiness --> Process
        Readiness --> Review
        Projects --> Process
        ProjectExec --> Process
        MemoryJournal --> Process
        MemoryJournal --> Diagnostics
    end

    subgraph Bridges ["Process & Subprocess Adapters"]
        Memory --> PythonBridge["python/memory_bridge.py"]
        Workflow -.CLI.-> AiderCLI["Aider CLI (python -m aider)"]
        Workflow -.CLI.-> GreptileCLI["Greptile CLI (node greptile.js)"]
    end

    subgraph External ["External Services & Storage"]
        PythonBridge -.Bolt.-> Neo4j[("Neo4j Database")]
        PythonBridge -.HTTPS.-> GoogleGemini["Google Gemini (LLM & Embeddings)"]
        Readiness -.HTTPS.-> GoogleGemini
        GreptileCLI -.HTTPS.-> GreptileAPI["Greptile Hosted Review API"]
        Store -.JSON.-> LocalFS[(".patchrecall/state.json")]
        MemoryJournal -.JSON/fsync.-> JournalFS[(".patchrecall/memory-journal/")]
        Workflow -.Files.-> ArtifactsFS[(".patchrecall/runs/<runId>/")]
    end

    Workspace -.HTTP /api/* .-> API
```

### Module Dependency Matrix

| Module | Directly Imports | Imported By |
| :--- | :--- | :--- |
| `server/types.ts` | *(none)* | `api.ts`, `diagnostics.ts`, `index.ts`, `memory-journal.ts`, `memory.ts`, `process.ts`, `project-execution.ts`, `projects.ts`, `readiness.ts`, `review.ts`, `store.ts`, `workflow.ts`, `workspace.tsx` |
| `server/process.ts` | `server/types.ts` | `api.ts`, `memory-journal.ts`, `memory.ts`, `project-execution.ts`, `projects.ts`, `readiness.ts`, `workflow.ts` |
| `server/store.ts` | `server/types.ts` | `api.ts`, `index.ts`, `memory.ts`, `workflow.ts` |
| `server/diagnostics.ts` | `server/types.ts` | `memory-journal.ts`, `workflow.ts`, `workspace.tsx` |
| `server/review.ts` | `server/types.ts` | `api.ts`, `readiness.ts`, `workflow.ts` |
| `server/projects.ts` | `server/process.ts`, `server/types.ts` | `api.ts`, `readiness.ts`, `workflow.ts` |
| `server/project-execution.ts` | `server/process.ts`, `server/types.ts` | `workflow.ts` |
| `server/readiness.ts` | `server/process.ts`, `server/projects.ts`, `server/review.ts`, `server/memory.ts`, `server/types.ts` | `api.ts`, `workflow.ts` |
| `server/memory.ts` | `server/process.ts`, `server/store.ts`, `server/types.ts` | `readiness.ts`, `workflow.ts` |
| `server/memory-journal.ts` | `server/diagnostics.ts`, `server/memory.ts`, `server/process.ts`, `server/store.ts`, `server/types.ts` | `workflow.ts` |
| `server/workflow.ts` | `server/diagnostics.ts`, `server/memory-journal.ts`, `server/memory.ts`, `server/process.ts`, `server/project-execution.ts`, `server/projects.ts`, `server/readiness.ts`, `server/review.ts`, `server/store.ts`, `server/types.ts` | `api.ts`, `index.ts` |
| `server/api.ts` | `server/process.ts`, `server/projects.ts`, `server/readiness.ts`, `server/review.ts`, `server/store.ts`, `server/types.ts`, `server/workflow.ts` | `index.ts` |
| `server/index.ts` | `server/api.ts`, `server/store.ts` | *(Application Entry Point)* |

---

## 2. End-to-End Call Chains

### Chain 1: Connect Repository & Detect Toolchain
1. **User Action:** Clicks "Clone & connect" or "Connect folder" in UI (`src/components/workspace.tsx:112`).
2. **Frontend HTTP:** Sends `POST /api/projects` with `{ url }` or `{ path }` (`workspace.tsx:102`).
3. **API Router:** Validates payload via Zod; dispatches to `RepositoryConnector.connect()` (`server/api.ts:63-78`).
4. **Git Operations:**
   - For GitHub URLs: calls `git clone --progress -- <url> .clone-<uuid>` with `protocol.file.allow=never` (`server/projects.ts:53`).
   - Normalizes and moves staging folder to `.patchrecall/repositories/repo-<hash>`.
   - Reads files via `git ls-files` (`server/projects.ts:157`).
5. **Toolchain Detection:** Inspects repository root manifests (`package.json`, `pom.xml`, `Cargo.toml`, etc.); derives `setup` and `checks` commands (`server/projects.ts:75-150`).
6. **Preflight Readiness Check:** Calls `checkReadiness()`, executing parallel checks across Git, toolchains, Aider version, Greptile account, and Graphiti health (`server/api.ts:72`, `server/readiness.ts:41-86`).
7. **Persistence:** Appends new `Project` to `store.data.projects`, writes `.patchrecall/state.json`, and returns HTTP 201 to browser.

---

### Chain 2: Start Task & Execute Workflow Run
1. **User Action:** Types task description and clicks "Run task" (`src/components/workspace.tsx:85`).
2. **Frontend HTTP:** Sends `POST /api/runs` with `{ projectId, task }`.
3. **API Router:** Dispatches to `workflow.create(project, task)` (`server/api.ts:99-104`).
4. **Worktree Preparation:**
   - Validates baseline HEAD (`git rev-parse HEAD^{commit}`).
   - Creates fixed comparison branch: `patchrecall/base-<id>`.
   - Adds clean worktree: `git worktree add -b patchrecall/<id> <worktreePath> <head>` (`server/workflow.ts:62`).
   - Writes generated `.generated-excludes` file.
   - Runs `project.setup` commands sequentially through `executeProject()` (`server/workflow.ts:63-68`).
   - Verifies worktree HEAD is untouched via `assertBaselineSource()` (`server/workflow.ts:69`).
5. **Baseline Diagnostics:**
   - Executes `project.checks` in clean worktree before any editing (`server/workflow.ts:71-77`).
   - Extracts regex observations; saves `baseline.json` and logs.
   - Re-verifies worktree source was not rewritten by tests.
6. **Context Recall:**
   - Sends probe request to Google Gemini API (`server/readiness.ts:24-37`).
   - Sends `search` request to Python bridge via stdin: `{ operation: "search", query: ... }` (`server/workflow.ts:82`).
   - Python bridge invokes `graph.search()`, returning relevant facts from Neo4j (`python/memory_bridge.py:61-64`).
7. **Code Editing (Aider):**
   - Writes `context.md` (recalled facts) and `task.md` (task prompt + baseline failure evidence) (`server/workflow.ts:135-138`).
   - Spawns Aider CLI: `python -m aider --model <model> --message-file task.md --read context.md ...` (`server/workflow.ts:139-145`).
   - Streams terminal output to client via run events.
8. **Candidate Validation:**
   - Computes candidate Git diff (`server/workflow.ts:157`).
   - Executes `project.checks` against edited worktree (`server/workflow.ts:159-160`).
   - If failing: feeds failure log into next attempt up to `maxAttempts`.
   - If passing: commits candidate worktree locally (`server/workflow.ts:175`).
9. **Code Review (Greptile):**
   - Spawns Greptile CLI: `node greptile.js review --branch <comparisonBranch> --json` (`server/workflow.ts:183`).
   - Verifies base SHA and candidate SHA did not move during review (`server/workflow.ts:187-188`).
   - Parses JSON findings via `parseReview()` (`server/review.ts:8-35`).
10. **Automatic Memory Journaling:**
    - Journals outcome or diagnostic to `.patchrecall/memory-journal/<id>.json` with fsync (`server/workflow.ts:192`).
    - Spawns Python bridge to sync episode to Graphiti/Neo4j (`server/memory-journal.ts:77`).
    - Sets run status to `"awaiting_fix"` (if findings exist) or `"awaiting_memory"` (if clean).

---

## 3. End-to-End Data Lifecycle

```mermaid
flowchart TD
    subgraph InputData ["1. Task & Context Ingestion"]
        UserPrompt["User Task Description"] --> TaskFile["task.md (Run Artifact)"]
        StoreSettings["Settings & Model IDs"] --> AiderArgs["Aider CLI Arguments"]
        GitHead["Committed HEAD SHA"] --> CompBranch["patchrecall/base-<id> Branch"]
    end

    subgraph BaselineData ["2. Baseline Diagnostic Evidence"]
        SetupCmds["Setup Commands"] --> SetupLogs["Activity Events"]
        CheckCmds["Configured Check Commands"] --> BaseLogs["baseline-check-<n>.log"]
        BaseLogs --> BaseExtract["Regex Observation Extraction"]
        BaseExtract --> BaseJSON["baseline.json"]
        BaseJSON --> TaskFile
        BaseLogs --> RecallQuery["Memory Recall Query"]
    end

    subgraph MemoryData ["3. Memory Retrieval & Injection"]
        RecallQuery --> PyBridgeSearch["Python Bridge: search"]
        PyBridgeSearch --> Neo4jRead[("Neo4j Active Facts")]
        Neo4jRead --> ContextFile["context.md (Run Artifact)"]
    end

    subgraph RepairData ["4. Candidate Repair & Validation"]
        TaskFile & ContextFile --> AiderExec["Aider CLI Execution"]
        AiderExec --> WorktreeFiles["Worktree Source Files"]
        WorktreeFiles --> CandDiff["candidate.patch"]
        WorktreeFiles --> CandChecks["candidate-check-<attempt>-<n>.log"]
        CandChecks --> CandJSON["candidate-checks-<attempt>.json"]
    end

    subgraph ReviewData ["5. Candidate Review Feedback"]
        CandChecks --"All Passed"--> CandCommit["Local Git Commit (candidateSha)"]
        CandCommit --> GreptileExec["Greptile CLI Review"]
        GreptileExec --> GreptileRaw["greptile-<attempt>.json / .log"]
        GreptileRaw --> FindingObjects["Structured Findings Array"]
    end

    subgraph PersistenceData ["6. Durable Retention & Sync"]
        CandCommit & FindingObjects & BaseJSON --> JournalEntry["Journal Entry (fsynced JSON)"]
        JournalEntry --> LocalJournal[(".patchrecall/memory-journal/<uuid>.json")]
        JournalEntry --"Remember Request"--> PyBridgeSync["Python Bridge: remember"]
        PyBridgeSync --> Neo4jWrite[("Neo4j Episodes & Edges")]
        JournalEntry --> StateJSON[(".patchrecall/state.json")]
    end
```

---

## 4. Node.js <-> Python Bridge Protocol

### Communication Architecture
- **Transport:** Standard input / standard output child process execution (`node:child_process` `spawn`).
- **Invocation Command:** `settings.python.command` running `patchrecall/python/memory_bridge.py` (`server/memory.ts:11-13`).
- **Isolation:** Environment runs with `PYTHONUNBUFFERED: "1"`, `GRAPHITI_TELEMETRY_ENABLED: "false"`, `NO_COLOR: "1"`.

### Request Protocol (Node.js -> Python via `stdin`)
Requests are sent as a single UTF-8 encoded JSON object terminated by stream end:

```json
{
  "operation": "health" | "search" | "remember" | "delete",
  "namespace": "repo_<sha256_hash_20>",
  "settings": {
    "memoryProvider": "gemini" | "openai" | "compatible",
    "memoryModel": "gemini-3.7-flash",
    "embeddingModel": "gemini-embedding-001",
    "rerankerModel": "gemini-3.7-flash",
    "memoryBaseUrl": "",
    "embeddingBaseUrl": "",
    "timeoutSeconds": 600
  },
  "query": "string (for search)",
  "scope": "verified" | "diagnostics (for search)",
  "name": "string (for remember)",
  "source": "string (for remember)",
  "episodeId": "uuid-v5-string (for remember)",
  "episode": {
    "task": "string",
    "attempt": 1,
    "status": "checked_candidate" | "accepted_candidate" | "diagnostic",
    "verification": "configured_checks_passed_and_review_returned_no_findings" | "unverified_diagnostic_history",
    "acceptance": "explicit_user_acceptance" | "not_recorded",
    "acceptedKnowledge": "string (optional)",
    "merged": false,
    "commit": "sha",
    "base": "sha",
    "files": ["string"],
    "baseline": { ... },
    "checks": [ ... ],
    "reviewFindings": [ ... ],
    "recordedAt": "ISO-8601"
  },
  "uuid": "string (for delete)"
}
```

### Response Protocol (Python -> Node.js via `stdout`)
The Python bridge prints diagnostic messages to stdout/stderr, but emits the final response packet as a single prefixed line:

`PATCHRECALL_RESULT={"ok": true, "data": ...}`  
or  
`PATCHRECALL_RESULT={"ok": false, "error": "Descriptive error message"}`

Node.js parses this explicitly via `result.output.split(/\r?\n/).findLast(line => line.startsWith("PATCHRECALL_RESULT="))` (`server/memory.ts:15`).

### Bridge Failure Modes & Recovery
1. **Missing Driver / Python Executable:** Node's `execute()` throws `CommandExecutionError: Cannot launch <pythonPath>` (`server/process.ts:38`).
2. **Missing Python Modules (`graphiti_core` or `neo4j`):** Python emits `ModuleNotFoundError` and exits code 1; `execute()` captures stderr and throws.
3. **Missing Environment Keys (`NEO4J_URI`, `NEO4J_PASSWORD`):** Python throws `ValueError("Set <name> in .env.local...")`; returned via `ok: false` and redacted before display.
4. **Neo4j Unreachable / Authentication Failure:** `driver.verify_connectivity()` or Graphiti call throws `neo4j.exceptions.ServiceUnavailable` or `AuthError`; returned via `ok: false`.
5. **Embedding Dimensionality Mismatch:** If embedding model does not return exactly 768 dimensions on Google path, Graphiti or preflight check rejects call.
6. **Subprocess Timeout:** If Python hangs on remote graph operation beyond `timeoutSeconds`, Node's timeout killer executes `taskkill /F` or `SIGTERM`, preserving partial output (`server/process.ts:27,44`).
7. **Journal Persistence on Failure:** If Graphiti fails during `remember`, the entry has ALREADY been written to `.patchrecall/memory-journal/<id>.json`. The receipt status remains `"pending"`, records the error, computes exponential backoff (`30s * 2^attempts`), and automatically retries via `MemoryJournal.flush()` (`server/memory-journal.ts:79-85`).
