# Phase 4: Workflow Trace & Implementation Audit

This document traces each of the 8 workflow steps claimed for AutomateCLI, evaluating the exact source code implementing each step and classifying each as **Fully Implemented**, **Partial**, **Stubbed**, or **Missing**.

---

## 1. End-to-End Workflow Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor User as Developer (UI)
    participant UI as Workspace (React)
    participant API as Api (server/api.ts)
    participant WF as Workflow (server/workflow.ts)
    participant Git as Git Worktree / Subprocess
    participant PyBridge as Python Memory Bridge
    participant Aider as Aider CLI
    participant Greptile as Greptile CLI
    participant Journal as MemoryJournal (fsync)
    participant Neo4j as Neo4j Graph DB

    Note over User, API: Step 1: Connect Repository
    User->>UI: Input GitHub URL or Local Path
    UI->>API: POST /api/projects
    API->>Git: git clone / ls-files / rev-parse
    API->>API: detectToolchain() & checkReadiness()
    API-->>UI: Project Registered (namespace: repo_<hash>)

    Note over User, WF: Step 2: Prepare Worktree
    User->>UI: Input task & click "Run task"
    UI->>API: POST /api/runs
    API->>WF: workflow.create(project, task)
    WF->>Git: git worktree add -b patchrecall/<id>
    WF->>Git: git rev-parse HEAD (baseSha)
    WF->>Git: Run project.setup commands in worktree
    WF->>Git: assertBaselineSource (verify HEAD unchanged)

    Note over WF, Git: Step 3: Diagnose Baseline
    WF->>Git: Execute project.checks in worktree
    Git-->>WF: Exit codes, stdout/stderr
    WF->>WF: extractObservations() & save baseline.json
    WF->>Git: assertBaselineSource (verify source unrewritten)

    Note over WF, Neo4j: Step 4: Recall Knowledge
    WF->>API: checkReadiness({ probeModel: true })
    WF->>PyBridge: stdin: search query + baseline failures
    PyBridge->>Neo4j: graph.search(group_ids=[namespace])
    Neo4j-->>PyBridge: Active Facts
    PyBridge-->>WF: Array of Facts

    Note over WF, Aider: Step 5: Repair / Implement
    WF->>WF: Write context.md & task.md (with baseline evidence)
    WF->>Aider: Spawn aider --message-file task.md --read context.md
    Aider-->>Git: Edits code in worktree
    Aider-->>WF: Streamed terminal events & exit 0

    Note over WF, Git: Step 6: Validate Candidate
    WF->>Git: Compute candidateGit diff
    WF->>Git: Execute project.checks in worktree
    alt Checks Fail
        WF->>Journal: Capture diagnostic outcome
        WF->>WF: Feed failure output as feedback into Step 5 (up to maxAttempts)
    else Checks Pass
        WF->>Git: git commit -m "AutomateCLI: <task>" (candidateSha)
        WF->>WF: Save candidate.patch
    end

    Note over WF, Greptile: Step 7: Review Candidate
    WF->>Greptile: Spawn greptile review --branch comparisonBranch --json
    Greptile-->>WF: Review JSON findings
    WF->>Git: Verify baseSha and candidateSha did not move
    WF->>WF: parseReview() into Findings array

    Note over User, Neo4j: Step 8: Retain / Accept Knowledge
    WF->>Journal: Capture outcome/diagnostic to local disk (fsync)
    Journal->>PyBridge: stdin: remember (episode body + verification status)
    PyBridge->>Neo4j: graph.add_episode()
    alt Findings exist
        WF-->>UI: Status "awaiting_fix" (User can trigger Repair or Finish)
    else Clean Review
        WF-->>UI: Status "awaiting_memory"
        User->>UI: (Optional) Enter accepted convention note & click "Accept"
        UI->>API: POST /api/runs/:id/action { action: "remember", note }
        API->>Journal: Capture kind: "accepted" (fsync)
        Journal->>PyBridge: remember episode with acceptedKnowledge
        PyBridge->>Neo4j: add_episode()
        WF-->>UI: Status "completed"
    end
```

---

## 2. Step-by-Step Implementation Audit

### Step 1: Connect Repository
- **Claimed Functionality:** Accepts GitHub URL or local directory; validates URL security; stages managed clones; auto-detects toolchain (Node, Maven, Gradle, Cargo, Go, Python, .NET, CMake); runs preflight readiness checks; generates isolated namespace.
- **Implementation Status:** **FULLY IMPLEMENTED**
- **Exact File & Line Citations:**
  - URL sanitization: `patchrecall/server/projects.ts:17-30` (`githubUrl`)
  - Clone management & serialization: `patchrecall/server/projects.ts:32-68` (`RepositoryConnector.connect`, `clone`)
  - Local repo validation: `patchrecall/server/projects.ts:152-163` (`inspectProject`)
  - Toolchain detection: `patchrecall/server/projects.ts:75-150` (`detectToolchain`)
  - Readiness check: `patchrecall/server/readiness.ts:41-86` (`checkReadiness`)
  - API endpoint: `patchrecall/server/api.ts:63-78` (`POST /api/projects`)
- **Evidence:** Tested by `tests/repositories.test.ts:10-33` (canonical URLs, injection prevention, duplicate serialization) and `tests/repositories.test.ts:55-65` (toolchain detection). Live test verified on `octocat/Hello-World`.

---

### Step 2: Prepare Worktree
- **Claimed Functionality:** Creates an isolated Git worktree from committed HEAD; leaves existing working directory and uncommitted edits untouched; creates a fixed comparison branch; generates `.generated-excludes`; runs project dependency setup commands; enforces source immutability.
- **Implementation Status:** **FULLY IMPLEMENTED**
- **Exact File & Line Citations:**
  - Comparison branch creation: `patchrecall/server/workflow.ts:48-49` (`git branch patchrecall/base-<id> <head>`)
  - Worktree creation: `patchrecall/server/workflow.ts:62` (`git worktree add -b patchrecall/<id> <worktree> <head>`)
  - Generated excludes: `patchrecall/server/workflow.ts:61` (`.generated-excludes` containing `.aider*`, `node_modules/`, `.venv/`, `.env*`, etc.)
  - Setup command execution: `patchrecall/server/workflow.ts:63-68` (`executeProject` for each setup command)
  - Baseline immutability assertion: `patchrecall/server/workflow.ts:69,89-91` (`assertBaselineSource`)
- **Evidence:** Tested by `tests/workflow.test.ts:79-86` (verifying dirty working copy remains intact and untouched), `tests/workflow.test.ts:160-166` (detached HEAD comparison branch), and `tests/workflow.test.ts:231-238` (asserting baseline setup cannot rewrite tracked files).

---

### Step 3: Diagnose Baseline
- **Claimed Functionality:** Runs configured checks before Aider touches any source code; captures exact exit codes and console output; extracts regex observations (file, line, column, error message); asserts tests did not rewrite tracked source; saves `baseline.json` and raw logs; honestly records passing baselines for feature requests.
- **Implementation Status:** **FULLY IMPLEMENTED**
- **Exact File & Line Citations:**
  - Pre-coding check execution: `patchrecall/server/workflow.ts:71-77` (`checks(run, "baseline", signal)`)
  - Observation regex extractor: `patchrecall/server/diagnostics.ts:5-28` (`extractObservations`)
  - Output artifact persistence: `patchrecall/server/workflow.ts:115-117` (`baseline-check-<n>.log`, `baseline.json`)
  - Assertion against test rewrites: `patchrecall/server/workflow.ts:74,89-91` (`assertBaselineSource`)
- **Evidence:** Tested by `tests/diagnostics.test.ts:6-23` (compiler pattern extraction across TS, Python, Maven, Go, Rust), `tests/workflow.test.ts:182-208` (baseline before recall/coding), `tests/workflow.test.ts:210-219` (honest all-passing baseline for feature requests), and `tests/workflow.test.ts:231-238` (blocking checks that rewrite source).

---

### Step 4: Recall Knowledge
- **Claimed Functionality:** Performs pre-flight model request access probes; searches Graphiti memory using task description plus observed baseline failure excerpts; scopes search by repository namespace; injects anti-prompt-injection headers.
- **Implementation Status:** **FULLY IMPLEMENTED**
- **Exact File & Line Citations:**
  - Google Gemini probe: `patchrecall/server/readiness.ts:7-39` (`googleAccess`)
  - Recall query formulation: `patchrecall/server/workflow.ts:81-82` (`query: task + observed baseline failures`)
  - Memory search IPC: `patchrecall/server/memory.ts:10-20` (`GraphitiMemory.request("search", ...)`)
  - Python bridge search handler: `patchrecall/python/memory_bridge.py:61-64` (`graph.search(...)`)
  - Anti-injection formatting: `patchrecall/server/memory.ts:22-25` (`memoryContext`)
- **Evidence:** Tested by `tests/workflow.test.ts:43-59` and `tests/workflow.test.ts:87-91` (halting cleanly on Graphiti failure). Fixture engine asserts memory injection: `tests/fixture-engine.mjs:10`.

---

### Step 5: Repair / Implement
- **Claimed Functionality:** Synthesizes `task.md` (task prompt, baseline evidence, feedback) and `context.md` (memory facts); launches Aider CLI with non-interactive flags; streams real-time stdout events to UI; saves raw logs.
- **Implementation Status:** **FULLY IMPLEMENTED**
- **Exact File & Line Citations:**
  - Context & task artifact preparation: `patchrecall/server/workflow.ts:135-138`
  - Baseline context injection: `patchrecall/server/diagnostics.ts:35-48` (`baselineContext`)
  - Aider CLI invocation & flags: `patchrecall/server/workflow.ts:139-145`
  - Output streaming to events: `patchrecall/server/workflow.ts:144` (`onOutput: text => this.event(run, "edit", text)`)
  - Execution log storage: `patchrecall/server/workflow.ts:146` (`aider-<attempt>.log`)
- **Evidence:** Tested by `tests/workflow.test.ts:43-59` (repair execution) and `tests/workflow.test.ts:60-64` (multi-attempt repair loop feeding validation failure into subsequent attempt).

---

### Step 6: Validate Candidate
- **Claimed Functionality:** Computes `git diff` against base SHA; executes candidate validation checks using the exact same plan as baseline; if checks fail, records diagnostic and re-enters repair loop up to `maxAttempts`; if checks pass, stages all changes and creates a local Git commit (`candidateSha`).
- **Implementation Status:** **FULLY IMPLEMENTED**
- **Exact File & Line Citations:**
  - Diff calculation: `patchrecall/server/workflow.ts:157` (`candidateGit diff`)
  - Candidate check execution: `patchrecall/server/workflow.ts:159-160` (`checks(run, "candidate", signal)`)
  - Bounded retry loop: `patchrecall/server/workflow.ts:151,161-168`
  - Local Git commit: `patchrecall/server/workflow.ts:173-176` (`git commit -m "AutomateCLI: <task>"`)
  - Patch generation: `patchrecall/server/workflow.ts:180` (`candidate.patch`)
- **Evidence:** Tested by `tests/workflow.test.ts:60-64` (failed validation triggering repair cycle) and `tests/workflow.test.ts:65-68` (validation attempt budget enforcement).

---

### Step 7: Review Candidate
- **Claimed Functionality:** Runs Greptile CLI in candidate worktree against fixed comparison branch; checks that base and candidate commits did not move; parses review JSON into structured findings; sets status to `awaiting_fix` if findings exist or `awaiting_memory` if clean.
- **Implementation Status:** **FULLY IMPLEMENTED**
- **Exact File & Line Citations:**
  - Greptile review invocation: `patchrecall/server/workflow.ts:183` (`greptile review --branch <comparisonBranch> --json`)
  - Worktree & base SHA stability checks: `patchrecall/server/workflow.ts:187-188`
  - Review JSON parser: `patchrecall/server/review.ts:8-35` (`parseReview`)
  - State branching: `patchrecall/server/workflow.ts:194` (`run.findings.length ? "awaiting_fix" : "awaiting_memory"`)
  - Review repair trigger: `patchrecall/server/workflow.ts:209-215` (`action(run, "fix")`)
- **Evidence:** Tested by `tests/boundaries.test.ts:7-15` (review JSON parsing and rejection of incomplete statuses), `tests/workflow.test.ts:43-59` (review repair cycle), and `tests/workflow.test.ts:69-73` (handling unknown review JSON).

---

### Step 8: Retain / Accept Knowledge
- **Claimed Functionality:** Automatically journals run outcomes and evidence before remote graph calls; persists to local disk with fsync; separates verified solutions from diagnostic failures via isolated namespaces (`namespace` vs `namespace__diagnostics`); supports explicit human acceptance note; retries graph sync with exponential backoff.
- **Implementation Status:** **FULLY IMPLEMENTED**
- **Exact File & Line Citations:**
  - Automatic journal capture: `patchrecall/server/workflow.ts:192,219,230`
  - Fsync atomic write: `patchrecall/server/memory-journal.ts:19-25` (`handle.sync()`)
  - Namespace isolation: `patchrecall/server/memory-journal.ts:44-53`
  - User acceptance action: `patchrecall/server/workflow.ts:224-233` (`action(run, "remember", note)`)
  - Background retry loop: `patchrecall/server/memory-journal.ts:71-85,106-112` (`MemoryJournal.start`)
  - Graphiti episode creation: `patchrecall/python/memory_bridge.py:65-71` (`graph.add_episode`)
- **Evidence:** Tested by `tests/workflow.test.ts:128-148` (automatic memory and recovery across simulated graph outages), `tests/workflow.test.ts:150-158` (diagnostic namespace separation), and `tests/workflow.test.ts:168-180` (recovering interrupted runs into diagnostic journal).

---

## 3. Summary Scorecard

| Step | Claimed Capability | Actual Code Status | Implementation Rating |
| :---: | :--- | :--- | :---: |
| **1** | Connect Repo & Detect Toolchain | Real Git clones, canonical URL validation, multi-toolchain manifest detection | **100% Fully Implemented** |
| **2** | Prepare Worktree & Isolate Baseline | Real `git worktree add`, excludes generation, setup command execution, SHA check | **100% Fully Implemented** |
| **3** | Diagnose Baseline Before Coding | Real check execution, log capture, regex location extraction, immutable baseline | **100% Fully Implemented** |
| **4** | Recall Context with Baseline Evidence | Real Graphiti IPC, namespace isolation, Google API probe, prompt guards | **100% Fully Implemented** |
| **5** | Repair / Implement with Aider | Real CLI invocation, `--message-file`, `--read`, streamed event capture | **100% Fully Implemented** |
| **6** | Validate Candidate & Bounded Retries | Real check execution, loop control, local git commit, patch generation | **100% Fully Implemented** |
| **7** | Review Candidate with Greptile | Real CLI review invocation, JSON parser, SHA immutability verification | **100% Fully Implemented** |
| **8** | Retain & Accept Knowledge | Fsynced local journal, `__diagnostics` separation, exponential backoff, user note | **100% Fully Implemented** |

**Orchestration Verdict:** The orchestration engine is **100% complete and fully implemented**. There are no stubs, no fake hardcoded success paths, and no mock bypasses in the production server codebase. All test mocking is strictly isolated within `patchrecall/tests/`.
