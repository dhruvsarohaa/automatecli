# AutomateCLI

AI-assisted code repair, review, testing, and project memory.

Use **Ask about code** for repository explanations and questions. Answers use bounded committed-source excerpts in an isolated worktree; no setup scripts, checks, hosted review or approved-memory writes run for a source question. A question that changes repository files is rejected. Use **Change code** for bugs, features and refactors; this path requires configured checks and preserves the original checkout.

Under **Engines → Hosted review**, choose whether unavailable Greptile review blocks a run (the default) or leaves a checked candidate explicitly **unreviewed**. Unreviewed candidates can be finished with their evidence, but cannot become approved project conventions. Repository access in Greptile still requires account-owner setup.

Transient memory failures retry three total attempts (2s and 4s delays). Set `PATCHRECALL_ALLOW_EMPTY_MEMORY=1` explicitly to allow an exhausted transient memory failure to continue with a visible empty-memory diagnostic. Credential/model errors remain blocking. Coding access is checked through Aider/LiteLLM, separately from memory model access.

AutomateCLI connects Aider, hosted Greptile review, and Graphiti/Neo4j through a local dashboard. It accepts GitHub URLs and local Git repositories, detects common toolchains, runs bounded repairs in separate worktrees, and automatically retains important outcomes.

The application directory, `.patchrecall/` data directory, existing branch names, namespaces, and saved executable paths retain their original identifiers. Existing configuration and history are not renamed or deleted.

## Start

From this directory:

```powershell
rtk npm ci
rtk npm run setup:engines
rtk npm run dev
```

Open http://127.0.0.1:3000/. RTK is the local command wrapper used on this machine; the application itself requires Node.js/npm, not RTK. For production, build with `npm run build` and start with `npm start`.

Keep provider and database credentials in the existing ignored `.env.local`. Do not overwrite a configured file with `.env.example`. The simplest route uses `GOOGLE_API_KEY`, `NEO4J_URI`, `NEO4J_USER`, and `NEO4J_PASSWORD`. The server aliases Google credentials to Aider's `GEMINI_API_KEY` when that variable is absent. Restart after environment changes.

Greptile authentication is separate. Run the configured CLI with `login --api-key` to store an organization key, or use browser login. Repository access must be enabled in its dashboard. The installed entry point is:

```powershell
rtk proxy node .\.engines\greptile\node_modules\greptile\dist\greptile.js whoami
```

Configure the coding, extraction, embedding, and reranking model IDs under **Engines**. Aider's Gemini identifier uses `gemini/<model>`; Graphiti's direct Google fields use the unprefixed model IDs. The current bridge requests 768-dimensional Google embeddings.

See [needed.md](needed.md) for prerequisites and current limitations.

## Connect a repository

**GitHub URL:** choose Connect repository → GitHub URL, paste a repository-root HTTPS URL, and select Clone & connect. SSH-style GitHub URLs are normalized to HTTPS. Private clones use your existing Git credentials, without interactive prompts. The application does not accept credentials embedded in URLs. Managed clones are stored under `.patchrecall/repositories/`, and reconnecting the same URL reuses its checkout.

**Local folder:** choose Local folder and enter the absolute Git repository-root path. Connecting does not move, stash, commit, or erase your local edits.

The app detects dependency setup and validation commands for common Node/npm/pnpm/Yarn, Python/uv, Maven, Gradle, Cargo, Go, .NET, and CMake projects. Detection is a suggestion, not proof of compatibility. Unknown layouts, monorepos, missing tests, native dependencies, and custom build tools can require commands in Repository settings.

Missing supported toolchains use a configured Docker image where available; Docker must already be installed and running. Images pull automatically on first execution. Node package managers can be provisioned through npm exec; Python/uv can provision Python 3.12 and an isolated worktree environment. The app does not silently install Docker or administrator-level host runtimes.

**Repository readiness** checks committed HEAD, local tools or Docker, configured validation, the coding executable, Greptile account/repository configuration, Graphiti connectivity, and model settings. Check readiness makes small live requests for the shared Gemini configuration. Every run repeats live access checks before editing. Other provider adapters report their unprobed access explicitly.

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
5. **Recall:** check current engine/model access, then search checked/accepted Graphiti memory using the task and observed failures. Baseline evidence remains available if an external service blocks further progress.
6. **Repair or implement:** give Aider the user's task, observed baseline output, and recalled context. All-passing baselines are explicitly labeled: no failure was observed, and feature/refactor tasks continue without inventing one.
7. **Test:** execute the same captured command plan and runtime selection after coding. Failed candidate checks feed bounded repairs. The Diagnose/Checks tabs show before/after command-level outcomes and captured output. This does not claim individual test cases improved unless the output establishes it.
8. **Review:** commit the candidate locally and request Greptile JSON review against the fixed comparison branch. Verify candidate/base identities. Automatically journal the outcome and baseline evidence.
9. **Retain and accept knowledge:** choose Repair findings, Finish run, or explicitly accept a project convention. Finishing never skips automatic memory. Baseline failures are not presented as the current candidate's results or a proven root cause.

The attempt budget includes both validation and review repairs. Commands have a configurable per-command timeout. No automatic push or merge occurs. Completed and failed worktrees remain available for inspection; download a candidate patch from the dashboard.

Baseline evidence is immutable across coding/review repairs. It runs once per new task, adds one pre-coding check-suite execution, and does not consume the coding-attempt budget. Per-check logs, `baseline.json`, and per-attempt candidate check JSON remain under the run's artifact directory. Captured output is redacted and bounded by the executor's 2 MB limit; interruption records explicitly say execution was incomplete. Prompts contain bounded excerpts, while the UI/artifacts retain the captured output. Output-derived locations include a link to the originating captured output and its line number; a stack frame may identify a dependency rather than the faulty source. No model-generated root-cause explanation is currently produced. Historical runs without a baseline retain their original evidence and are labeled as having no recorded baseline.

Generated dependency, build, environment, and Aider cache files are excluded from candidate staging through a run-specific Git excludes file. Existing tracked files still remain visible to Git. Passing checks and a no-findings review apply only to the reviewed candidate and configured checks.

## Automatic memory, including outages

Important checked outcomes, review findings, validation failures, cancellations, and blocked runs are written to a fsynced, atomically replaced local journal under `.patchrecall/memory-journal/` before Graphiti synchronization. Records include the task, exact commits, files, command outcomes, bounded failure excerpts, review findings, verification status, acceptance status, and explicit `merged: false`. Raw run evidence remains in `.patchrecall/runs/`.

Checked candidates and explicit accepted conventions use the repository's existing namespace. Unverified failures and unresolved findings use its separate `__diagnostics` namespace and are excluded from normal coding recall. The Memory view can search either collection.

Graphiti failure leaves a visible **Saved locally · sync pending** receipt. Automatic retries use exponential backoff, pause after eight unsuccessful attempts, and recover persisted pending records on startup. Retry graph sync manually after fixing configuration, credentials, or service access. Manual retry uses current model settings. Stable episode UUIDs are reused for replay; upstream extraction is not claimed to provide an exactly-once transaction across all graph writes.

A run can finish with a durable local record while graph synchronization is pending. The UI distinguishes those states. The app cannot guarantee remote writes during an outage or retention when the local disk itself is unwritable. It never labels a failed repair as a verified solution.

Memory is scoped by the resolved local repository path, shared across branches of that checkout, and remains retrieval-based context rather than fine-tuning. It is not a cross-repository user profile. Deleting an individual graph fact does not erase its source episode or local journal.

## Persistence and external services

- Local: UI, orchestration, Git, source worktrees, setup/check processes, history, evidence, and journal.
- Google with the shared Gemini route: coding prompts/code context, extraction, and embeddings.
- Greptile: hosted review inputs and account service.
- Configured Neo4j (currently Aura on this machine): persistent graph data.
- `.env.local`: model/database credentials; Greptile also manages its own credential store.

The server binds to 127.0.0.1 and checks local Host/Origin headers. It is intended for trusted, single-user local use. It is not a public multi-user service.

## Verify

An opt-in real-engine check is available from the app directory:

```powershell
rtk proxy node --import tsx scripts/verify-live.ts
```

It consumes provider requests, exercises the real HTTP workflow for a source question, bug, feature and refactor, and checks extra assertions against candidates. It uses disposable repositories and graph namespaces, cleans its graph records, and retains private local evidence. Hosted review may remain unavailable and is reported separately; a passing check is not a claim that every future query will succeed.

```powershell
rtk npm test
rtk npm run typecheck
rtk npm run build
```

Tests use real temporary Git repositories, clones, branches, worktrees, subprocesses, and HTTP with deterministic stand-ins for model/review services. Live clone, provider, database, and hosted-review checks must be reported separately. No completed model-backed workflow or quality improvement should be claimed from fixture tests.

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for upstream attribution.

