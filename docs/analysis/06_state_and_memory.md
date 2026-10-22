# Phase 6: State, Memory, and Storage Architecture

This document provides complete schema specifications for all local storage files, details the durable write-ahead memory journal and Graphiti synchronization mechanism, analyzes namespace separation between verified knowledge and diagnostic history, and documents Neo4j graph usage.

---

## 1. Storage Topology & Schemas

AutomateCLI stores all state locally within `.patchrecall/` (or the path set by `PATCHRECALL_DATA_DIR`). The data layer does not use a traditional SQL engine; instead, it uses file-backed structured JSON stores with atomic file swapping and POSIX permissions.

```
.patchrecall/
├── backups/                             # Pre-mutation backup copies of state.json
├── memory-journal/                      # Fsynced write-ahead journal records
│   └── <uuid>.json                      # Individual durable memory records
├── repositories/                        # Staged checkouts for managed GitHub clones
│   └── repo-<hash>/                     # Clean Git repositories
├── runs/                                # Per-run evidence directories
│   └── <runId>/                         # Run artifacts
│       ├── task.md                      # Synthesized Aider prompt
│       ├── context.md                   # Formatted Graphiti memory facts
│       ├── generated-excludes           # Run-specific Git excludes
│       ├── baseline.json                # Pre-coding check metadata & outcomes
│       ├── baseline-check-<n>.log       # Raw pre-coding console logs
│       ├── aider-<attempt>.log          # Raw Aider stdout/stderr
│       ├── candidate-checks-<attempt>.json # Post-coding check metadata
│       ├── candidate-<attempt>-check-<n>.log # Raw post-coding console logs
│       ├── candidate.patch              # Formatted patch against baseSha
│       ├── greptile-<attempt>.json      # Raw Greptile review JSON
│       └── greptile-<attempt>.log       # Raw Greptile CLI terminal logs
├── worktrees/                           # Isolated working copies for candidate edits
│   └── <runId>/                         # Disposable Git worktrees
└── state.json                           # Primary application state store
```

---

### Schema 1: Primary State (`.patchrecall/state.json`)

```typescript
{
  settings: {
    aider: { command: string, args: string[] },
    greptile: { command: string, args: string[] },
    python: { command: string, args: string[] },
    model: string,                                // e.g. "gemini/gemini-3.7-flash"
    memoryProvider: "gemini" | "openai" | "compatible",
    memoryModel: string,                          // e.g. "gemini-3.7-flash"
    embeddingModel: string,                       // e.g. "gemini-embedding-001"
    rerankerModel: string,                        // e.g. "gemini-3.7-flash"
    memoryBaseUrl: string,
    embeddingBaseUrl: string,
    maxAttempts: number,                          // 1 to 5 (default: 3)
    timeoutSeconds: number                        // 30 to 1800 (default: 600)
  },
  projects: [
    {
      id: string,                                 // UUID
      name: string,                               // e.g. "owner/repo" or directory name
      path: string,                               // Absolute path to repository root
      namespace: string,                          // e.g. "repo_1d7ed7bd7b8649479b12"
      baseBranch: string,                         // e.g. "main" or "HEAD"
      language: string,                           // "TypeScript", "Python", "Java", etc.
      setup: [{ command: string, args: string[] }], // Commands executed during worktree setup
      checks: [{ command: string, args: string[] }],// Validation commands
      createdAt: string,                          // ISO-8601
      sourceUrl?: string,                         // GitHub HTTPS URL
      managed?: boolean,                          // True if cloned under .patchrecall/repositories
      autoConfigure?: boolean,                    // True if auto-detection active
      runtime?: {
        mode: "host" | "container",
        image?: string,
        toolchain: string,
        requirements: string[],
        notes: string[]
      },
      readiness?: {
        checkedAt: string,
        ready: boolean,
        items: [{
          id: string,
          name: string,
          status: "ready" | "warning" | "action_required",
          detail: string,
          action?: string,
          url?: string
        }]
      }
    }
  ],
  runs: [
    {
      id: string,                                 // UUID
      projectId: string,
      projectName: string,
      task: string,                               // User prompt
      createdAt: string,
      updatedAt: string,
      status: "running" | "awaiting_fix" | "awaiting_memory" | "completed" | "blocked" | "failed" | "cancelled",
      phases: [
        {
          id: "prepare" | "diagnose" | "recall" | "edit" | "validate" | "review" | "remember",
          status: "pending" | "running" | "done" | "failed" | "skipped",
          detail: string
        }
      ],
      attempt: number,
      branch: string,                             // e.g. "patchrecall/8f413a1e"
      worktree: string,                           // Absolute path to candidate worktree
      baseSha: string,                            // SHA of committed HEAD before run
      candidateSha: string,                       // SHA of candidate commit created by AutomateCLI
      reviewedSha: string,                        // SHA of candidate commit reviewed by Greptile
      comparisonBranch?: string,                  // e.g. "patchrecall/base-8f413a1e"
      originalDirty?: boolean,                    // True if working tree had uncommitted edits
      settings: Settings,                         // Snapshot of settings used for this run
      facts: [
        {
          uuid: string,
          fact: string,
          source: string[],
          validAt?: string,
          invalidAt?: string
        }
      ],
      findings: [
        {
          id: string,
          file: string,
          line?: number,
          severity: string,
          body: string
        }
      ],
      checks: [
        {
          command: { command: string, args: string[] },
          code: number | null,
          output: string,
          at: string,
          error?: string,
          observations?: [
            {
              message: string,
              file?: string,
              line?: number,
              column?: number,
              outputLine: number,
              sourceText: string
            }
          ]
        }
      ],
      diff: string,                               // Full unified diff
      changedFiles: string[],
      events: [{ at: string, phase: PhaseId, message: string }],
      error?: string,
      memoryNote?: string,                        // Explicit convention note if accepted
      memoryReceipts?: [
        {
          id: string,                             // Journal UUID
          kind: "outcome" | "accepted" | "diagnostic",
          status: "pending" | "synced",
          createdAt: string,
          attempts: number,
          episodeId?: string,
          error?: string,
          nextRetryAt?: string
        }
      ],
      baseline?: {
        startedAt: string,
        completedAt?: string,
        plan: [{ command: string, args: string[] }],
        checks: CheckResult[]
      },
      validationRuntime?: Project["runtime"]
    }
  ]
}
```

---

### Schema 2: Baseline Evidence (`.patchrecall/runs/<runId>/baseline.json`)

```json
{
  "baseSha": "1d7ed7bd7b8649479b12876a3f4e912440b8a1c2",
  "runtime": { "mode": "host", "toolchain": "Node.js" },
  "startedAt": "2026-10-22T00:15:00.000Z",
  "completedAt": "2026-10-22T00:15:04.250Z",
  "plan": [
    { "command": "node", "args": ["check.mjs"] }
  ],
  "checks": [
    {
      "command": { "command": "node", "args": ["check.mjs"] },
      "code": 1,
      "output": "sum.mjs:1:14: AssertionError: sum(2,3) must equal 5\n",
      "at": "2026-10-22T00:15:04.240Z",
      "observations": [
        {
          "message": "sum.mjs:1:14: AssertionError: sum(2,3) must equal 5",
          "file": "sum.mjs",
          "line": 1,
          "column": 14,
          "outputLine": 1,
          "sourceText": "sum.mjs:1:14: AssertionError: sum(2,3) must equal 5"
        }
      ]
    }
  ]
}
```

---

### Schema 3: Durable Memory Journal Record (`.patchrecall/memory-journal/<uuid>.json`)

```json
{
  "receipt": {
    "id": "e3b0c442-98fc-5c14-9afb-f4c8996fb924",
    "kind": "accepted",
    "status": "synced",
    "createdAt": "2026-10-22T00:16:30.000Z",
    "attempts": 1,
    "episodeId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"
  },
  "runId": "0f92fcb7-74c0-41be-b80f-ee2de3e40072",
  "project": {
    "id": "p-1234",
    "name": "example/project",
    "namespace": "repo_1d7ed7bd7b8649479b12"
  },
  "settings": { ... },
  "payload": {
    "name": "Checked candidate 0f92fcb7",
    "source": "AutomateCLI run 0f92fcb7; commit c4d89a2b; journal e3b0c442",
    "episodeId": "e3b0c442-98fc-5c14-9afb-f4c8996fb924",
    "episode": {
      "task": "Correct sum implementation using named exports.",
      "attempt": 2,
      "status": "accepted_candidate",
      "verification": "configured_checks_passed_and_review_returned_no_findings",
      "acceptedKnowledge": "For this project, preserve named exports.",
      "acceptance": "explicit_user_acceptance",
      "merged": false,
      "commit": "c4d89a2b0e4178a9c1",
      "base": "1d7ed7bd7b8649479b12",
      "files": ["sum.mjs"],
      "baseline": { ... },
      "checks": [ ... ],
      "reviewFindings": [],
      "recordedAt": "2026-10-22T00:16:30.000Z"
    }
  }
}
```

---

## 2. Durable Journal & Synchronization Mechanism

```mermaid
flowchart TD
    RunComplete["Run Finishes, Fails, or Stopped"] --> CheckVerified{"Checks Passed &<br/>Zero Review Findings?"}
    
    CheckVerified --"Yes"--> NamespaceNormal["Namespace: project.namespace<br/>Kind: 'outcome' or 'accepted'"]
    CheckVerified --"No"--> NamespaceDiag["Namespace: project.namespace__diagnostics<br/>Kind: 'diagnostic'"]
    
    NamespaceNormal & NamespaceDiag --> GenUUID["Compute Deterministic UUIDv5-style ID<br/>sha256(runId + attempt + sha + kind + note)"]
    GenUUID --> ScrubSecrets["redact(JSON.stringify(payload))<br/>Mask all tokens and keys"]
    ScrubSecrets --> FsyncWrite["Atomic Write with fsync:<br/>open(.tmp) -> write -> fsync -> rename(<uuid>.json)"]
    FsyncWrite --> UpdateRun["Attach MemoryReceipt (status: pending) to Run<br/>Update store state"]
    
    UpdateRun --> AttemptSync{"Sync to Graphiti Now?<br/>(defer: false)"}
    AttemptSync --"Yes"--> CallBridge["Spawn python memory_bridge.py<br/>operation: 'remember'"]
    
    CallBridge --"Success"--> MarkSynced["Receipt status: 'synced'<br/>Save episodeId<br/>fsync update"]
    CallBridge --"Error / Offline"--> CalcBackoff["Receipt status: 'pending'<br/>attempts += 1<br/>nextRetryAt = now + min(1h, 30s * 2^attempts)<br/>Record error in receipt<br/>fsync update"]
    
    subgraph BackgroundRecovery ["Background Recovery Loop (60s timer + restart recovery)"]
        Timer["Timer fires or App starts"] --> ScanJournal["Read files in .patchrecall/memory-journal/"]
        ScanJournal --> FilterPending["Filter status == 'pending'"]
        FilterPending --> CheckAttempts{"attempts < 8 AND<br/>now >= nextRetryAt?"}
        CheckAttempts --"Yes"--> CallBridge
        CheckAttempts --"No"--> WaitManual["Pause automatic retries.<br/>Require manual 'Retry graph sync' click"]
    end
```

### Write-Ahead Invariants
1. **Fsync Before Network:** An entry is guaranteed to be flushed to persistent physical disk (`handle.sync()` in `server/memory-journal.ts:23`) before any outbound subprocess or network call is made to Graphiti or Neo4j.
2. **Deterministic Deduplication:** Journal file names and episode IDs are derived deterministically from SHA-256 hashes of the run ID, attempt number, commit SHA, classification, and acceptance note (`server/memory-journal.ts:46-47`). Re-running a sync or recovering from a crash reuses the exact same identifier, preventing duplicate graph node insertion.
3. **Bounded Automatic Retries:** If Graphiti or Neo4j is offline, automatic background retries execute with exponential backoff ($30s, 60s, 120s, 240s, 480s, 960s, 1920s, 3600s$). After 8 consecutive failures, automatic retries pause to conserve system resources (`server/memory-journal.ts:100`). The UI surfaces an explicit notification and a manual "Retry graph sync" button (`server/api.ts:120-123`).

---

## 3. Namespace Isolation: Knowledge vs Diagnostics

A critical architectural guarantee of AutomateCLI is that **failures, syntax errors, and intermediate review critiques never pollute the verified knowledge graph**.

### Code Enforcement (`patchrecall/server/memory-journal.ts:44-53`)
```typescript
const verified = kind !== "diagnostic" && Boolean(run.reviewedSha) && run.checks.length > 0 && run.checks.every(checkPassed) && run.findings.length === 0;
const classification = verified ? kind : "diagnostic";
...
const project = { ...original, namespace: verified ? original.namespace : `${original.namespace}__diagnostics` };
```

### Isolation Boundary Table

| Feature / Behavior | Checked Solution Namespace (`repo_<hash>`) | Diagnostic History Namespace (`repo_<hash>__diagnostics`) |
| :--- | :--- | :--- |
| **Trigger Conditions** | Candidate passed all validation checks AND Greptile returned zero review findings AND run was finished or convention accepted. | Check execution failed, compiler errors occurred, Greptile returned review findings, run was cancelled, or run was interrupted by crash. |
| **Default Coding Recall** | **INCLUDED.** Injected into `context.md` during Step 4 (`Recall knowledge`) for subsequent runs. | **STRICTLY EXCLUDED.** Normal coding recall queries only `group_ids=[namespace]` (`python/memory_bridge.py:63`). |
| **UI Search Visibility** | Accessible via "Checked outcomes & accepted conventions" filter (`workspace.tsx:238`). | Accessible ONLY when developer explicitly switches dropdown to "Diagnostic history · not verified solutions". |
| **Aider Prompt Ingestion**| Formatted as general facts with provenance. | Never injected into future Aider runs as facts; current run's own baseline failures are injected only as immediate local evidence. |

---

## 4. Neo4j Graph Usage & Schema

Graphiti Core interacts directly with Neo4j via Cypher queries executed through the official `neo4j` Python driver (`AsyncGraphDatabase`).

### Graph Structure
- **Entity Nodes (`EntityNode`):** Represent extracted software concepts, functions, libraries, conventions, and architectural rules.
- **Entity Edges (`EntityEdge`):** Directed relationships connecting entities with properties:
  - `uuid`: Unique identifier.
  - `group_id`: Set to `namespace` (e.g. `repo_1d7ed7bd7b8649479b12`) or `namespace__diagnostics`.
  - `fact`: Extracted statement (e.g., *"AutomateCLI uses named exports for sum"*).
  - `episodes`: Array of source episode UUIDs establishing provenance.
  - `valid_at`: Timestamp when fact became true.
  - `invalid_at`: Timestamp when fact was superseded or refuted (null for active facts).
- **Episodes (`Episode`):** Raw JSON event payloads containing the complete execution context, commit SHAs, test results, and user acceptance notes.
- **Indexes & Constraints:** Built automatically on startup via `await graph.build_indices_and_constraints()` (`python/memory_bridge.py:56`).

### Query Constraints Enforced by AutomateCLI
1. **Multi-Tenancy / Repository Separation:** Every query and insertion is strictly partitioned by `group_ids=[namespace]`. Repository A cannot view or search Repository B's facts.
2. **Cross-Repository Delete Protection:** When deleting a fact (`python/memory_bridge.py:75-76`), the bridge queries `edge = await EntityEdge.get_by_uuid(...)` and asserts:
   ```python
   if edge.group_id not in (namespace, namespace + "__diagnostics"):
       raise ValueError("That fact belongs to another repository.")
   ```
   This prevents a tenant from deleting facts belonging to another project.
