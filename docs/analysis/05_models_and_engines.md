# Phase 5: AI Models & Engine Integration Analysis

This document provides a forensic audit of all AI engines, models, providers, configuration parameters, and invocation mechanisms configured in AutomateCLI.

---

## 1. Engine & Model Configuration Matrix

| Engine / Component | Claimed Role | Actually Wired in Code? | Invocation Mode | Model Identifiers Found | Config Keys & Environment Variables | Live Readiness Status |
| :--- | :--- | :---: | :--- | :--- | :--- | :--- |
| **Aider** | Code editing & iterative repair | **YES** | CLI subprocess (`python -m aider`) | `gemini/gemini-3.7-flash` (in `.patchrecall/state.json`) | `settings.aider.command`, `settings.aider.args`, `settings.model`, `GEMINI_API_KEY`, `GOOGLE_API_KEY` | Pinned `aider-chat==0.86.2` installed in `.engines/aider/`. In tests, replaced by `fixture-engine.mjs`. |
| **Greptile** | Hosted code review | **YES** | CLI subprocess (`node greptile.js`) | Upstream hosted models (managed by Greptile service) | `settings.greptile.command`, `settings.greptile.args`, `GREPTILE_API_KEY`, local CLI auth (`~/.greptile`) | Pinned `greptile@3.6.2` installed in `.engines/greptile/`. Account authentication verified. In tests, replaced by `fixture-engine.mjs`. |
| **Graphiti Core** | Knowledge graph extraction & search | **YES** | Subprocess bridge (`python python/memory_bridge.py`) | Text: `gemini-3.7-flash`<br/>Embedding: `gemini-embedding-001`<br/>Reranker: `gemini-3.7-flash` | `settings.python.command`, `settings.memoryModel`, `settings.embeddingModel`, `settings.rerankerModel`, `GOOGLE_API_KEY`, `OPENAI_API_KEY` | Pinned `graphiti-core[google-genai]==0.31.1` installed in `.engines/graphiti/`. In tests, replaced by `FixtureMemory`. |
| **Neo4j** | Graph database backing Graphiti | **YES** | Bolt driver in Python bridge (`AsyncGraphDatabase`) | N/A (database engine) | `NEO4J_URI`, `NEO4J_USER`, `NEO4J_PASSWORD` | Configured with remote Neo4j Aura cloud instance in `.env.local`. Local Docker container option in `compose.yaml`. Connectivity verified. |
| **Google Gemini API** | Preflight model probing & embedding verification | **YES** | Direct Node.js `fetch` (REST API) | Probed: `gemini-3.7-flash`, `gemini-embedding-001` (768 dim) | `GOOGLE_API_KEY`, `GEMINI_API_KEY` | Live checks pass for embedding (768 dim) and model metadata; earlier shared text requests experienced transient HTTP 503 from provider. |

---

## 2. Forensic Analysis by Engine

### 1. Aider (Coding Engine)
- **Code Wiring:** `patchrecall/server/workflow.ts:139-148`.
- **Command Invocation:**
  ```powershell
  <pythonPath> -m aider `
    --model <settings.model> `
    --message-file <runArtifacts>/task.md `
    --read <runArtifacts>/context.md `
    --chat-history-file <runArtifacts>/aider-history.md `
    --input-history-file <runArtifacts>/aider-input-history `
    --yes-always `
    --no-auto-commits `
    --no-dirty-commits `
    --no-gitignore `
    --no-check-update `
    --no-suggest-shell-commands `
    --no-pretty `
    --no-stream `
    --analytics-disable
  ```
- **Execution Directory:** Directly inside the isolated worktree directory `run.worktree` (`.patchrecall/worktrees/<runId>`).
- **Flags Analysis:**
  - `--yes-always`: Disables interactive confirmation prompts.
  - `--no-auto-commits` & `--no-dirty-commits`: Strictly prevents Aider from creating Git commits. The orchestration layer retains exclusive authority over Git commits and diff tracking.
  - `--no-gitignore`: Prevents Aider from modifying repository `.gitignore` files.
  - `--analytics-disable`: Disables Aider usage telemetry.
  - `--message-file` & `--read`: Delivers prompt instructions and memory reference context via immutable temporary files rather than shell arguments.
- **Environment Handling:** Node automatically aliases `GOOGLE_API_KEY` into `GEMINI_API_KEY` in `server/index.ts:9`. Passes `NO_COLOR: "1"` and `PYTHONUNBUFFERED: "1"`.
- **Live Run Requirements:** Valid provider API key with remaining token quota for the configured model.

---

### 2. Greptile (Code Review Engine)
- **Code Wiring:** `patchrecall/server/workflow.ts:183`, `patchrecall/server/readiness.ts:71-77`, `patchrecall/server/review.ts:4-35`.
- **Command Invocations:**
  - Preflight Account Probe: `node <greptileBin> whoami` (executed in target repository path).
  - Preflight Config Probe: `node <greptileBin> config --json` (checks repository access).
  - Review Execution: `node <greptileBin> review --branch <comparisonBranch> --json`.
- **Output Handling:**
  - Stdout is captured and parsed as JSON.
  - Progress logging on stderr is isolated and prevented from corrupting JSON parsing (`patchrecall/server/process.ts:37`, `patchrecall/tests/fixture-engine.mjs:17`).
  - Strict JSON validation: rejects incomplete review statuses (`pending`, `running`, `processing`, `failed`, `error`). Rejects responses lacking structured finding arrays.
- **Telemetry:** Injects `GREPTILE_TELEMETRY_DISABLED: "1"` in process environment.
- **Live Run Requirements:**
  1. Target repository must be hosted on GitHub/GitLab with an active remote (`git remote`).
  2. Greptile CLI authenticated via `login` or `GREPTILE_API_KEY`.
  3. Repository enabled in the Greptile organization dashboard.
  4. Active review quota / credits on Greptile account.

---

### 3. Graphiti Core (Knowledge Graph Memory)
- **Code Wiring:** `patchrecall/server/memory.ts:9-21`, `patchrecall/python/memory_bridge.py:1-91`.
- **Protocol:** Stdin/stdout JSON-RPC over Python subprocess.
- **Graphiti Operations Implemented:**
  1. `health`: Tests Neo4j connectivity via `AsyncGraphDatabase.driver`.
  2. `search`:
     - Queries `graph.search(query, group_ids=[scope], num_results=8)`.
     - Scopes to `project.namespace` (for verified facts) or `project.namespace__diagnostics` (for diagnostic history).
     - Returns only active facts (`fact.invalid_at is None`).
  3. `remember`:
     - Submits episode via `graph.add_episode(...)`.
     - Injects custom extraction prompt:
       > *"Preserve the exact observed outcome, verification status, acceptance status, commit, and provenance. Baseline checks occurred before coding; candidate checks occurred after coding. Keep their results and commits distinct. Extracted output locations are observations, not a proven root cause. A passing baseline is not an error and does not establish that a later feature works. Only explicit acceptedKnowledge expresses an approved convention. A checked candidate is not necessarily merged. Diagnostic failures and review suggestions are not verified solutions. Never generalize beyond the stated checks and repository."*
  4. `delete`: Deletes entity edge by UUID after verifying `edge.group_id` belongs to repository namespace.
- **Live Run Requirements:** Pinned Python packages (`graphiti-core[google-genai]`), accessible Neo4j database, and provider credentials with structured output and embedding quota.

---

### 4. Neo4j (Graph Storage Engine)
- **Code Wiring:** `patchrecall/python/memory_bridge.py:21,33,54`.
- **Database Schema & Constraints:**
  - Graphiti automatically builds its required indexes and constraints via `await graph.build_indices_and_constraints()` (`python/memory_bridge.py:56`).
  - Graphiti constructs an entity-relationship graph connecting `EntityNode`s via `EntityEdge`s grouped by `group_id` (`namespace`).
- **Connection Configuration:**
  - URI, User, and Password read from `process.env` in Python bridge.
  - Active configuration in `.env.local` points to a hosted Neo4j Aura cloud instance (`neo4j+s://...`).
  - Local option available via `patchrecall/compose.yaml` (Neo4j 5.26 Community).
- **Live Run Requirements:** Reachable Neo4j instance with read/write permissions.

---

### 5. Direct LLM Probes (Google Gemini)
- **Code Wiring:** `patchrecall/server/readiness.ts:7-39`.
- **API Calls:**
  - `GET https://generativelanguage.googleapis.com/v1beta/models/<model>`: Validates that provider recognizes configured models.
  - `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`: Sends `{"contents":[{"parts":[{"text":"Reply OK."}]}],"generationConfig":{"maxOutputTokens":32}}` to verify live text inference quota.
  - `POST https://generativelanguage.googleapis.com/v1beta/models/<embeddingModel>:embedContent`: Sends `{"content":{"parts":[{"text":"AutomateCLI readiness check"}]},"outputDimensionality":768}` to verify embedding dimensions.
- **Live Run Requirements:** Active Google API key with non-exhausted rate limits.

---

## 3. Configuration Inventory

### Model Identifiers Found in Code & State

| Model Role | Setting Key | Value in `.patchrecall/state.json` | Fallback / Supported Formats |
| :--- | :--- | :--- | :--- |
| **Aider Coding Model** | `settings.model` | `"gemini/gemini-3.7-flash"` | Any provider accepted by Aider (`provider/model` or `openai/...`, `anthropic/...`) |
| **Memory Extraction Model** | `settings.memoryModel` | `"gemini-3.7-flash"` | Any Google Gemini or OpenAI model supported by Graphiti |
| **Embedding Model** | `settings.embeddingModel`| `"gemini-embedding-001"` | Must return exactly 768 dimensions on Google path |
| **Reranker Model** | `settings.rerankerModel` | `"gemini-3.7-flash"` | Cross-encoder model supported by Graphiti |
| **Memory Base URL** | `settings.memoryBaseUrl` | `""` (empty = provider default) | Custom OpenAI-compatible `/v1` endpoint |
| **Embedding Base URL** | `settings.embeddingBaseUrl` | `""` (empty = provider default) | Custom OpenAI-compatible embedding endpoint |

### Operational Limits Found

| Parameter | Setting Key | Default Value | Allowable Range |
| :--- | :--- | :--- | :--- |
| **Maximum Attempts** | `settings.maxAttempts` | `3` | `1` to `5` (`server/api.ts:17`) |
| **Command Timeout** | `settings.timeoutSeconds` | `600` (10 minutes) | `30` to `1800` (30 seconds to 30 minutes) (`server/api.ts:17`) |
| **Server Timeout** | `server.requestTimeout` | `1_800_000` (30 minutes) | Fixed (`server/index.ts:25`) |
| **Output Buffer Limit** | `raw.length > 2_000_000` | 2 Megabytes | Hard cap before termination (`server/process.ts:32`) |
| **Max Journal Retries** | `entry.receipt.attempts >= 8`| 8 automatic retries | Pauses until manual retry (`server/memory-journal.ts:100`) |

---

## 4. Live vs Mocked Verification Status

1. **Aider:** Fully wired to production CLI. Installed in `.engines/aider/`. The automated test suite (`tests/workflow.test.ts`) points `settings.aider.command` to `tests/fixture-engine.mjs` to keep tests deterministic, fast, and offline.
2. **Greptile:** Fully wired to production CLI. Installed in `.engines/greptile/`. Automated tests substitute `fixture-engine.mjs`.
3. **Graphiti & Neo4j:** Fully wired via `python/memory_bridge.py`. Automated tests substitute `FixtureMemory` class in `tests/workflow.test.ts:16-22`.
4. **Current Live Run Status:** As noted in `outputs/patchrecall-verification.md` and `patchrecall/needed.md`, engine versions, Greptile login, Neo4j connectivity, and 768-dim embeddings have passed point-in-time checks. However, **a complete end-to-end live model-backed run (Aider repair + Greptile hosted review + Graphiti knowledge extraction) has not been completed**, primarily due to upstream provider capacity (transient HTTP 503 errors on shared Gemini endpoints) and hosted Greptile review credit prerequisites.
