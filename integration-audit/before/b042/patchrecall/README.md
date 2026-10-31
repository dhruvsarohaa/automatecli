# AutomateCLI

AI-assisted code repair, review, testing, and project memory.

AutomateCLI connects your coding engine, hosted Greptile review, and persistent local context memory through a local dashboard. Graphiti/Neo4j synchronization is optional. It accepts GitHub URLs and local Git repositories, detects common toolchains, runs bounded repairs in separate worktrees, and automatically retains important outcomes.

The application directory, `.patchrecall/` data directory, existing branch names, namespaces, and saved executable paths retain their original identifiers. Existing configuration and history are not renamed or deleted.

## Start

From this directory:

```powershell
rtk npm ci
rtk npm run setup:engines
rtk npm run dev
```

Open http://127.0.0.1:3000/. RTK is the local command wrapper used on this machine; the application itself requires Node.js 24+ and npm, not RTK. For production, build with `npm run build` and start with `npm start`.

Choose an API key, local model, or signed-in Codex CLI, Claude Code or Antigravity connection under **Engines**. Keys can be saved separately from run history in the local credential store, or supplied by the existing ignored `.env.local`. Do not overwrite a configured file with `.env.example`. Local memory requires no provider or database credentials. Restart after environment-file changes. See [CONNECTIONS.md](CONNECTIONS.md).

Greptile authentication is separate. Run the configured CLI with `login --api-key` to store an organization key, or use browser login. Repository access must be enabled in its dashboard. The installed entry point is:

```powershell
rtk proxy node .\.engines\greptile\node_modules\greptile\dist\greptile.js whoami
```

Configure your coding connection under **Engines**. Extraction, embedding and reranking models are needed only if you enable optional Graphiti synchronization. The Google graph bridge requests 768-dimensional embeddings.

See [needed.md](needed.md) for prerequisites and current limitations.

## Connect a repository

**GitHub URL:** choose Connect repository → GitHub URL, paste a repository-root HTTPS URL, and select Clone & connect. SSH-style GitHub URLs are normalized to HTTPS. Private clones use your existing Git credentials, without interactive prompts. The application does not accept credentials embedded in URLs. Managed clones are stored under `.patchrecall/repositories/`, and reconnecting the same URL reuses its checkout.

**Local folder:** choose Local folder and enter the absolute Git repository-root path. Connecting does not move, stash, commit, or erase your local edits.

The app detects dependency setup and validation commands for common Node/npm/pnpm/Yarn, Python/uv, Maven, Gradle, Cargo, Go, .NET, and CMake projects. Detection is a suggestion, not proof of compatibility. Unknown layouts, monorepos, missing tests, native dependencies, and custom build tools can require commands in Repository settings.

Missing supported toolchains use a configured Docker image where available; Docker must already be installed and running. Images pull automatically on first execution. Node package managers can be provisioned through npm exec; Python/uv can provision Python 3.12 and an isolated worktree environment. The app does not silently install Docker or administrator-level host runtimes.

**Repository readiness** checks committed HEAD, local tools or Docker, configured validation, the coding executable, Greptile account/repository configuration, the local memory database and coding settings. Gemini coding readiness makes a small live text request when requested or before a task edits code. Other provider adapters report their unprobed access explicitly. Optional graph services do not gate local recall.

Provider token balances and future availability are not inferred. Greptile's actual review credit entitlement is checked when it accepts a review. Missing GitHub/Greptile permissions require account-owner authorization; the app provides a recovery link.

## Commands and execution

Commands are executable/argument pairs, without shell interpolation. For npm on Windows, invoke Node plus npm's JavaScript entry point. Repository settings are preserved after a manual save; Detect setup again explicitly replaces them with detected suggestions.

Use `{worktree}` in a command or argument for the candidate directory. Container commands run inside `/workspace`; choose executable paths valid in that image.

The host executor strips provider/database credentials from the environment passed to repository setup and validation. Container execution mounts only the worktree, does not forward those credentials or the Docker socket, and applies process, CPU, memory, and privilege restrictions. Dependency installation can require network access. Containers do not constitute a universal guarantee against malicious source or build scripts. Host mode provides worktree separation, not OS process isolation.

## A run

1. Detect setup when automatic configuration is enabled and require at least one validation command.
2. Capture committed HEAD in a named comparison branch and register the run. A detached checkout is supported.
3. **Prepare:** create a clean candidate worktree and execute dependency setup. Local uncommitted edits stay untouched and are excluded from the candidate.
4. **Diagnose:** run every configured check before Aider changes code. Save actual exit codes, captured output, and conservative output-derived locations/messages. A normal nonzero check result is evidence for repair; a launch error, timeout, cancellation, or output-limit interruption records an incomplete check and blocks coding. Setup/checks that rewrite tracked source also block the run.
5. **Recall:** check current engine/model access, then search committed context and checked/accepted local memory using the task and observed failures. Baseline evidence remains available if a coding or review service blocks further progress.
6. **Repair or implement:** give Aider the user's task, observed baseline output, and recalled context. All-passing baselines are explicitly labeled: no failure was observed, and feature/refactor tasks continue without inventing one.
7. **Test:** execute the same captured command plan and runtime selection after coding. Failed candidate checks feed bounded repairs. The Diagnose/Checks tabs show before/after command-level outcomes and captured output. This does not claim individual test cases improved unless the output establishes it.
8. **Review:** commit the candidate locally and review the checked diff with the selected coding model, or optionally request Greptile JSON review against the fixed comparison branch. Verify candidate/base identities. Automatically journal the outcome and baseline evidence.
9. **Retain and accept knowledge:** choose Repair findings, Finish run, or explicitly accept a project convention. Finishing never skips automatic memory. Baseline failures are not presented as the current candidate's results or a proven root cause.

The attempt budget includes both validation and review repairs. Commands have a configurable per-command timeout. No automatic push or merge occurs. Completed and failed worktrees remain available for inspection; download a candidate patch from the dashboard.

Baseline evidence is immutable across coding/review repairs. It runs once per new task, adds one pre-coding check-suite execution, and does not consume the coding-attempt budget. Per-check logs, `baseline.json`, and per-attempt candidate check JSON remain under the run's artifact directory. Captured output is redacted and bounded by the executor's 2 MB limit; interruption records explicitly say execution was incomplete. Prompts contain bounded excerpts, while the UI/artifacts retain the captured output. Output-derived locations include a link to the originating captured output and its line number; a stack frame may identify a dependency rather than the faulty source. No model-generated root-cause explanation is currently produced. Historical runs without a baseline retain their original evidence and are labeled as having no recorded baseline.

Generated dependency, build, environment, and Aider cache files are excluded from candidate staging through a run-specific Git excludes file. Existing tracked files still remain visible to Git. Passing checks and a no-findings review apply only to the reviewed candidate and configured checks.

## Persistent memory, issues and test history

Adding a repository indexes up to 400 selected committed README, manifest, documentation and source files. The overview reports the same commit, detected languages, nested package modules, structure and configured checks. It labels uncommitted edits explicitly. HEAD changes replace stale context. Public repositories also receive an automatic model overview grounded in the complete readable README and inspected static imports. See SMART_CONTEXT.md for context policies, planning, limits and evidence.

SQLite full-text search retrieves committed context, explicit accepted lessons and checked outcomes. Raw check evidence and unverified diagnostics have separate filters. Results include source, run and commit provenance; pins rank first. Editing a lesson updates future local recall. Removing an entry creates a persistent local tombstone, while run artifacts remain available. External graph copies are not changed by these controls. Memory is scoped to one registered checkout, shared across its branches; it is retrieval-based context, not fine-tuning or a cross-repository user profile.

Every baseline and candidate command is indexed with its attempt, exit result, execution error, commit and bounded output. Earlier candidate artifacts are imported on startup. **Workbench → Tests** provides filters, output and links to the run. A recorded pass applies to its saved snapshot and configured command, not necessarily the present checkout or an individual test case.

**Workbench → Issues** shows open GitHub Issues, excluding pull requests, plus clearly labelled review findings, recorded check failures and source annotations. Difficulty follows explicit complexity labels where available, otherwise a labelled title-based estimate. GitHub access failures are displayed as unavailable, with stale cached issues when available. Public repositories need no token; private repositories need issue read access configured under Engines. The list is paginated and capped at 2,000 GitHub API entries per refresh.

Finished, blocked and stopped runs also enter the fsynced local journal. Local-only storage is the default. Optional Graphiti synchronization runs in the background, retries with bounded backoff, and can be retried from **Memory → Storage & optional graph sync**. Graph outages do not block local recall or erase local evidence. Diagnostics remain outside the graph's checked-solution namespace. Back up the data directory while the app is stopped, including state, SQLite, journal and artifacts. Disk failures still require recovery from a backup.

See [CURRENT_AUDIT.md](CURRENT_AUDIT.md) for the implementation audit, measured retrieval performance and remaining limits.

## Persistence and external services

- Local: UI, orchestration, Git, source worktrees, setup/check processes, full-text context index, history, evidence and journal.
- Coding provider or authenticated CLI: coding prompts and code context, according to the selected connection.
- Optional graph providers: extraction and embeddings when graph synchronization is enabled.
- Greptile: hosted review inputs and account service.
- Optional configured Neo4j: synchronized graph data.
- GitHub REST API: repository open issue metadata.
- `.env.local`: model/database credentials; Greptile also manages its own credential store.

The server binds to 127.0.0.1 and checks local Host/Origin headers. It is intended for trusted, single-user local use. It is not a public multi-user service.

## Verify

```powershell
rtk npm test
rtk npm run typecheck
rtk npm run build
```

Tests use real temporary Git repositories, clones, branches, worktrees, subprocesses, and HTTP with deterministic stand-ins for model/review services. Live clone, provider, database, and hosted-review checks must be reported separately. No completed model-backed workflow or quality improvement should be claimed from fixture tests.

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for upstream attribution.

