# AutomateCLI Engine Matrix (02_engine_matrix.md)

**Audit Date**: 2026-10-22  
**Auditor**: Agent A (Senior Software Architect & Code Auditor)  
**Codebase**: `patchrecall` on branch `fix/audit` (`cb4dd1a`)

---

## 1. Engine & Role Matrix

| Engine Role | Cloud Backend | Local Backend | Evidence Level (Cloud) | Evidence Level (Local) | Notes / Gaps |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **Repair & Code Editing** | Aider CLI + Gemini / OpenAI | Aider CLI + Ollama (`ollama/...`) OR `FixtureRepairEngine` | **L4** (Live Gemini 3.5 run in benchmark) | **L2** (Fixture test) / **L3** (Aider executable probe) | Aider supports local Ollama endpoints via model string. No dedicated in-process Ollama repair adapter exists; it relies on Aider CLI. |
| **Hosted Code Review** | Greptile CLI + Greptile Hosted SaaS | `FixtureReviewEngine` | **L3** (Readiness probe & auth verified) | **L2** (Fixture tests & sanitized JSON) | **GAP**: Greptile has **no local backend**. Network-off execution fails Greptile review. No local Ollama review engine is implemented. |
| **Project Memory & Graph** | Graphiti + Neo4j Aura + Gemini/OpenAI | Graphiti + Local Neo4j + Compatible local LLM OR `FixtureMemoryEngine` | **L3** (Readiness & write probe verified) | **L2** (In-memory fixture store & tombstone tests) | Graphiti requires structured JSON extraction, embeddings, and log-probability reranking. Standard chat-only local models fail. |
| **Repository Diagnostics** | Host Toolchain (Node, Maven, Python, etc.) | Host Toolchain OR Docker Container | **L6** (Multi-toolchain tested) | **L6** (Tested with host shims & command timeouts) | Docker execution boundary documented in `SECURITY.md`. Containers run validation only; orchestration remains on host. |

---

## 2. Deep Dive Per Engine

### 2.1 Repair Engine (`AiderRepairEngine`)

- **Adapter File**: `patchrecall/server/engines/aider.ts:11-96`
- **Interface**: `RepairEngine` (`patchrecall/server/engines/types.ts:17-22`)
- **Invocation & Isolation Flags**:
  - `--config <folder>/empty.aider.conf.yml`: Prevents reading user global `~/.aider.conf.yml` or repo configs that could inject dirty commits or git pushes.
  - `--no-auto-commits`: Disables Aider's automated git commits so that AutomateCLI controls candidate commit creation and identity.
  - `--no-dirty-commits`: Forbids committing dirty state.
  - `--no-lint` & `--no-test`: Ensures Aider does not invoke unmonitored local linters/tests; all verification is orchestrated by AutomateCLI's frozen candidate validator.
  - `--no-gitignore`: Allows editing files even if matching local gitignore rules.
  - `--no-check-update` & `--analytics-disable`: Prevents network leakage and update prompts.
  - `--yes-always`: Non-interactive headless execution.
  - `--message-file <folder>/task.md`: Passes task instructions, baseline failures, and loop feedback.
  - `--read <folder>/context.md`: Reads recalled memory facts as read-only reference markdown.
- **Environment Isolation (`aiderEnvironment`)**:
  - In `patchrecall/server/env.ts:50-59`: Explicitly strips `NEO4J_URI`, `NEO4J_USER`, `NEO4J_PASSWORD`, `GREPTILE_API_KEY`.
  - Only passes provider API keys relevant to the selected coding model (`GOOGLE_API_KEY`, `OPENAI_API_KEY`, etc.).
- **Offline / Local Behavior**:
  - If model is set to `ollama/<model>` and an Ollama server is running locally on port 11434, Aider can connect locally.
  - If network is off and a cloud model is configured, Aider exits with a connection error (exit code non-zero), which AutomateCLI logs and marks the cycle failed without corrupting the repository.

---

### 2.2 Review Engine (`GreptileReviewEngine`)

- **Adapter File**: `patchrecall/server/engines/greptile.ts:10-134`
- **Interface**: `ReviewEngine` (`patchrecall/server/engines/types.ts:38-43`)
- **Invocation & Flags**:
  - `greptile review --branch <comparisonBranch> --json`
  - Runs in the isolated worktree directory.
- **Integrity & Stability Enforcements**:
  - Before parsing review output, verifies that the comparison branch has not moved (`git rev-parse <comparisonBranch>^{commit} === run.baseSha`).
  - Verifies candidate stability (`git rev-parse HEAD === run.candidateSha`).
  - Verifies worktree is clean using excludes (`git status --porcelain`).
- **Review Parsing Contract (`review.ts`)**:
  - Versioned to contract `3.6.2`.
  - Scans for top-level or nested failure indicators (`status: "failed"` anywhere in root, review, or comments).
  - Extracts comments and structured line findings.
  - Rejects malformed or ambiguous JSON payloads.
- **Environment Isolation (`greptileEnvironment`)**:
  - In `patchrecall/server/env.ts:60-65`: Explicitly strips `NEO4J_*`, `GOOGLE_*`, `OPENAI_*`.
  - Passes only `GREPTILE_API_KEY` and path toolchains.
- **Offline / Local Gaps (CRITICAL AUDIT FINDING)**:
  - **No local review adapter exists**. Greptile is fundamentally a SaaS platform that requires remote repository indexing on `app.greptile.com`.
  - In an air-gapped or network-off environment, live review **cannot function**.
  - The only offline-capable review adapter is `FixtureReviewEngine` (`fixtures.ts`), which returns predefined mock findings.

---

### 2.3 Memory Engine (`GraphitiMemoryEngine`)

- **Adapter File**: `patchrecall/server/engines/graphiti.ts:8-47`
- **Interface**: `MemoryEngine` (`patchrecall/server/engines/types.ts:45-50`)
- **Subprocess Bridge**: `patchrecall/python/memory_bridge.py:1-147`
- **Python Environment**: Dedicated virtual environment located at `patchrecall/.engines/graphiti/` (Python 3.11 with `graphiti-core==0.31.1`).
- **Graph Invariants & Fixes**:
  - **F01 UUID Resolution**: In Graphiti 0.31.1, supplying a UUID to `add_episode` requires the `EpisodicNode` to already exist. `memory_bridge.py:101-116` checks `EpisodicNode.get_by_uuid` and pre-creates the node before calling `add_episode`.
  - **F14 Tombstone Deletion**: Deleting a fact writes a persistent `:FactTombstone` node in Neo4j and filters tombstones out of subsequent search queries to prevent fact resurrection.
  - **F12 Write Probing**: `checkReadiness({ probeWrite: true })` executes a transactional Cypher query `CREATE (n:ReadinessProbe) DELETE n` to verify write permissions before running a task.
- **Environment Isolation (`memoryEnvironment`)**:
  - In `patchrecall/server/env.ts:66-74`: Explicitly strips `GREPTILE_API_KEY`.
  - Passes only `NEO4J_URI`, `NEO4J_USER`, `NEO4J_PASSWORD`, `NEO4J_DATABASE`, and the selected LLM provider keys.
- **Offline / Local Capability**:
  - Graphiti can connect to a local Neo4j instance (`bolt://localhost:7687`).
  - Supports `memoryProvider: "compatible"` with `memoryBaseUrl: "http://localhost:11434/v1"`.
  - **Caveat**: The local model endpoint must support structured extraction schemas and logit reranking; standard text completion models fail during Graphiti's extraction phase.

---

## 3. Upstream Licensing & Attribution Audit

`patchrecall/THIRD_PARTY_NOTICES.md` and `EngineRegistry.getAttributions()` / `getThirdPartyNotices()` declare:

| Component | Upstream Author | License | Source / Reference | Application Use |
| :--- | :--- | :--- | :--- | :--- |
| **Aider** | Paul Gauthier & contributors | **Apache License 2.0** | `https://github.com/Aider-AI/aider` | Subprocess code editing & repair |
| **Greptile** | Greptile AI | **Proprietary CLI / MIT workflows** | `https://www.greptile.com`, `https://github.com/greptileai/skills` | Hosted pull-request style code review |
| **Graphiti** | Zep Software, Inc. & contributors | **Apache License 2.0** | `https://github.com/getzep/graphiti` | Temporal knowledge graph memory |
| **Neo4j Driver** | Neo4j, Inc. | **Apache License 2.0** | `https://github.com/neo4j/neo4j-python-driver` | Python async graph database driver |
| **shadcn/ui Button** | shadcn | **MIT License** | `https://github.com/shadcn-ui/ui` | Button component composition pattern |
| **IBM Plex Fonts** | IBM | **SIL Open Font License** | `https://github.com/IBM/plex` | Typography (Plex Sans & Plex Mono) |

### Integrity Verification:
- No upstream engine code was vendored or plagiarized into this repository.
- All upstream tools are installed as distinct packages/binaries.
- The UI exposes an **Engines & attribution** page (`workspace.tsx:327-360`) linking directly to all upstream projects.
- The project documentation contains **zero claims** of in-house foundation models or custom fine-tuning.
