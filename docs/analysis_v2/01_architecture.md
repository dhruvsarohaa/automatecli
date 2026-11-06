# AutomateCLI Architecture (v2) — System & Engine-Port Design (01_architecture.md)

**Audit Date**: 2026-10-22  
**Auditor**: Agent A (Senior Software Architect & Code Auditor)  
**Codebase**: `patchrecall` on branch `fix/audit` (`cb4dd1a`)

---

## 1. System Architecture

AutomateCLI is a local Node.js development workbench and orchestration engine. It coordinates pretrained AI coding engines, code review services, and temporal knowledge graphs without training or fine-tuning foundation models.

```mermaid
graph TD
    subgraph Client ["Client Layer (Browser)"]
        UI["Next.js React UI<br/>(workbench.tsx)"]
    end

    subgraph Service ["Local Node.js Orchestrator (127.0.0.1:3000)"]
        API["HTTP API Server<br/>(api.ts)"]
        Store["State & Evidence Store<br/>(store.ts with .store.lock)"]
        WorkflowSM["Workflow State Machine<br/>(workflow.ts)"]
        Journal["Memory Journal<br/>(memory-journal.ts)"]
        Proc["Process Runner & Shims<br/>(process.ts)"]
        Registry["Engine Registry<br/>(engines/registry.ts)"]
    end

    subgraph Adapters ["Engine Adapter Layer (engines/)"]
        Repair["RepairEngine<br/>(AiderRepairEngine / Fixture)"]
        Review["ReviewEngine<br/>(GreptileReviewEngine / Fixture)"]
        Memory["MemoryEngine<br/>(GraphitiMemoryEngine / Fixture)"]
    end

    subgraph External ["Upstream Engines & Services"]
        AiderCLI["Aider CLI Subprocess<br/>(in isolated worktree)"]
        GreptileAPI["Greptile Hosted Review<br/>(via greptile CLI)"]
        PyBridge["Python Bridge<br/>(memory_bridge.py)"]
        Neo4j[("Neo4j Graph Database<br/>(EpisodicNodes, Edges, Tombstones)")]
        LLM["Foundation LLM Provider<br/>(Google Gemini / OpenAI)"]
    end

    UI <-->|HTTP JSON API| API
    API --> WorkflowSM
    API --> Store
    WorkflowSM --> Store
    WorkflowSM --> Journal
    WorkflowSM --> Registry
    WorkflowSM --> Proc

    Registry --> Repair
    Registry --> Review
    Registry --> Memory

    Repair -->|Subprocess + Flags| AiderCLI
    Review -->|Subprocess + JSON| GreptileAPI
    Memory -->|Stdin/Stdout JSON IPC| PyBridge

    PyBridge --> Neo4j
    AiderCLI --> LLM
    PyBridge --> LLM
    GreptileAPI --> LLM
```

---

## 2. Module Dependency Graph

The project enforces clean separation between HTTP handling, state management, orchestration logic, and engine adapters.

```mermaid
graph TD
    Index["server/index.ts"] --> Api["server/api.ts"]
    Index --> Store["server/store.ts"]
    Index --> Workflow["server/workflow.ts"]

    Api --> Workflow
    Api --> Store
    Api --> Projects["server/projects.ts"]
    Api --> Readiness["server/readiness.ts"]
    Api --> EnginesReg["server/engines/registry.ts"]

    Workflow --> Store
    Workflow --> Journal["server/memory-journal.ts"]
    Workflow --> EnginesReg
    Workflow --> Process["server/process.ts"]
    Workflow --> Diagnostics["server/diagnostics.ts"]
    Workflow --> ProjExec["server/project-execution.ts"]

    EnginesReg --> AiderAdapter["server/engines/aider.ts"]
    EnginesReg --> GreptileAdapter["server/engines/greptile.ts"]
    EnginesReg --> GraphitiAdapter["server/engines/graphiti.ts"]
    EnginesReg --> FixturesAdapter["server/engines/fixtures.ts"]

    AiderAdapter --> Process
    AiderAdapter --> Env["server/env.ts"]
    AiderAdapter --> Diagnostics

    GreptileAdapter --> Process
    GreptileAdapter --> Review["server/review.ts"]
    GreptileAdapter --> Env

    GraphitiAdapter --> Process
    GraphitiAdapter --> Env

    Journal --> Store
    Journal --> MemoryBridge["python/memory_bridge.py"]
```

---

## 3. Workflow Sequence Diagram

Every task follows a strict 7-phase sequence. Notice how candidate validation occurs on a committed, frozen snapshot, and candidate checks are validated to prevent worktree mutations.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant UI as Workbench UI
    participant WF as Workflow
    participant Git as Local Git Worktree
    participant Toolchain as Repository Toolchain
    participant Repair as RepairEngine (Aider)
    participant Review as ReviewEngine (Greptile)
    participant Journal as MemoryJournal
    participant Memory as MemoryEngine (Graphiti)

    User->>UI: Submit task ("Fix off-by-one bug")
    UI->>WF: POST /api/runs
    Note over WF: Phase 1: Prepare
    WF->>Git: git worktree add -b patchrecall/xxx <worktree> HEAD
    WF->>Toolchain: Run setup commands
    WF->>Git: Verify baseline source untouched

    Note over WF: Phase 2: Diagnose
    WF->>Toolchain: Run validation checks on clean baseline
    Toolchain-->>WF: Exit codes + logs (baseline.json)
    WF->>Git: Verify checks did not mutate tree

    Note over WF: Phase 3: Recall
    WF->>Memory: search(query + observed baseline failures)
    Memory-->>WF: Recalled facts with provenance & validity

    loop Up to maxAttempts (Default: 3)
        Note over WF: Phase 4: Repair
        WF->>Repair: repair(run, task, context.md, baselineContext)
        Repair->>Git: Write code edits in worktree
        
        Note over WF: Candidate Freezing (F02)
        WF->>Git: git add -A && git commit -m "AutomateCLI: ..."
        WF->>Git: Record candidateSha & treeHash
        
        Note over WF: Phase 5: Validate
        WF->>Toolchain: Run candidate checks
        WF->>Git: Assert post-check HEAD == pre-check HEAD && status is clean
        
        alt Checks Failed
            WF->>Journal: capture(run, "diagnostic")
            Note over WF: Feed failure logs back to RepairEngine
        else Checks Passed
            Note over WF: Phase 6: Review
            WF->>Review: review(branch, json)
            Review-->>WF: Parsed findings (Contract 3.6.2)
            WF->>Journal: capture(run, "outcome" / "diagnostic")
            break Candidate Verified
        end
    end

    Note over WF: Phase 7: Retain / Accept
    User->>UI: Accept convention or Finish run
    UI->>WF: POST /api/runs/:id/action ("remember" / "finish")
    WF->>Journal: capture(run, "accepted", note)
    Journal-->>Memory: Background sync to Graphiti Neo4j
    WF-->>UI: Run completed with full evidence
```

---

## 4. Engine-Port Layer Architecture

The engine-port abstraction decouples the orchestration logic (`workflow.ts`) from specific CLI arguments, environment variable handling, and output parsing.

```mermaid
classDiagram
    class RepairEngine {
        <<interface>>
        +id: string
        +name: string
        +repair(run: Run, project: Project, options: RepairOptions): Promise~RepairResult~
        +checkReadiness(settings: Settings, signal?: AbortSignal): Promise~ReadinessStatus~
    }

    class ReviewEngine {
        <<interface>>
        +id: string
        +name: string
        +review(run: Run, project: Project, options: ReviewOptions): Promise~ReviewResult~
        +checkReadiness(project: Project, settings: Settings, signal?: AbortSignal): Promise~ReadinessItem~
    }

    class MemoryEngine {
        <<interface>>
        +id: string
        +name: string
        +request(operation: string, project: Project, settings: Settings, payload: object): Promise~T~
        +checkReadiness(settings: Settings, options: object): Promise~ReadinessStatus~
    }

    class AiderRepairEngine {
        +repair()
        +checkReadiness()
        -writeIsolatedConfig()
        -writeTaskMarkdown()
    }

    class GreptileReviewEngine {
        +review()
        +checkReadiness()
        -verifyBranchStability()
        -verifyCandidateStability()
    }

    class GraphitiMemoryEngine {
        +request()
        +checkReadiness()
        -invokePythonBridge()
    }

    class FixtureRepairEngine {
        +repair()
        +checkReadiness()
    }

    class FixtureReviewEngine {
        +review()
        +checkReadiness()
    }

    class FixtureMemoryEngine {
        +request()
        +checkReadiness()
        -memoryStore: Map
    }

    class EngineRegistry {
        -repairEngines: Map
        -reviewEngines: Map
        -memoryEngines: Map
        +registerRepair(engine: RepairEngine)
        +registerReview(engine: ReviewEngine)
        +registerMemory(engine: MemoryEngine)
        +getRepair(id: string): RepairEngine
        +getReview(id: string): ReviewEngine
        +getMemory(id: string): MemoryEngine
        +listRegistered(): object
        +getAttributions(): EngineAttribution[]
        +getThirdPartyNotices(): object[]
    }

    RepairEngine <|.. AiderRepairEngine
    RepairEngine <|.. FixtureRepairEngine
    ReviewEngine <|.. GreptileReviewEngine
    ReviewEngine <|.. FixtureReviewEngine
    MemoryEngine <|.. GraphitiMemoryEngine
    MemoryEngine <|.. FixtureMemoryEngine

    EngineRegistry o-- RepairEngine
    EngineRegistry o-- ReviewEngine
    EngineRegistry o-- MemoryEngine
```

### Fallback & Resolution Logic
1. **Settings-driven resolution**: `Workflow` consults `run.settings.engineRegistry?.repair` (or `store.data.settings.engineRegistry?.repair`).
2. **Registry lookup**: `EngineRegistry.getRepair(id)` looks up the registered instance.
3. **Graceful default fallback**: If an unknown engine ID is passed (e.g. invalid string), `EngineRegistry` logs and safely falls back to `"aider"`, `"greptile"`, or `"graphiti"`.
4. **Constructor injection**: `Workflow` constructor accepts optional custom engine instances (`new Workflow(store, memory, repairEngine, reviewEngine)`), enabling zero-process mock testing.
