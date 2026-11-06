# AutomateCLI

A local workbench that runs AI coding agents in a separate worktree, with checks before and after and a review bound to the exact commit. Memory recall and the learning pipeline are experimental.

Use **Ask repository** for repository explanations and questions. Answers use bounded committed-source excerpts in an isolated worktree; no setup scripts, checks, hosted review or approved-memory writes run for a source question. A question that changes repository files is rejected. Scoped questions use only approved source paths. Use **Change code** for bugs, features and refactors; this path requires configured checks and preserves the original checkout.

Open **Engines** in the navigation to reach **Connections**. Under **Review & run policies**, choose the selected coding model, hosted Greptile review, a model endpoint, the configured AutomateCLI reviewer, or explicitly skipped review. Review is required unless explicitly skipped or set to best effort. Best-effort policy retains a checked candidate explicitly **unreviewed** when review fails. Accepted conventions require passing checks and completed clean review for the same candidate commit. Existing historical conventions remain editable. Greptile repository setup applies only when that reviewer is selected.

Persistent local memory is the default: repository context, every check attempt, run outcomes and accepted conventions are indexed in SQLite without a model API. Graph synchronization and task graph recall are separate choices. **Require graph recall** blocks permitted public-source repairs when graph recall is unavailable; **Try graph recall** retains local context and the original graph error when recall fails. **Local only · no graph access** avoids graph health, extraction, embedding, reranking, recall and synchronization calls. Explicit local-only records stay local even if graph access is enabled later. Pending records from other modes are preserved while synchronization is disabled. Private and scoped projects remain local.

Transient graph recall failures retry three total attempts (2s and 4s delays). Set `PATCHRECALL_ALLOW_EMPTY_MEMORY=1` explicitly to let required graph recall continue after an exhausted transient failure, with visible degraded-recall evidence and local context retained. Under required graph recall, credential/model errors remain blocking. Coding access is checked separately; a memory fallback does not bypass coding or validation requirements.

AutomateCLI connects Aider, supported signed-in account CLIs, a structured fixer, selectable review and optional Graphiti/Neo4j through a local dashboard. It accepts GitHub URLs, local Git repositories and non-Git folders, detects common toolchains, runs bounded repairs in separate worktrees, and automatically retains important outcomes. Non-Git folders use managed snapshots with downloadable changes and conflict-checked explicit apply. The learning inbox exposes quarantined examples; approval and training remain in the existing local Python pipeline.

The canonical checkout is the Documents project containing this README. The b042 worktree is retained as a reference. See [the consolidation audit](../integration-audit/REPORT.md) for the feature inventory, UI passes and validation evidence.

## Model review without a remote repository

Choose **Model endpoint · local or remote** in Review mode. Configure a compatible `/v1` base URL and the exact loaded model ID, for example an Ollama server at `http://127.0.0.1:11434/v1`. HTTP is allowed for loopback endpoints; other endpoints require HTTPS. Credentials, fragments, and query parameters are rejected in endpoint URLs. An authenticated reviewer can use `AUTOMATECLI_REVIEW_API_KEY` from the local environment; keys are not entered into or returned by the settings form.

The adapter uses `/models` to check model presence and `/chat/completions` with JSON output for a separate review request. No edit or shell tools are supplied. Small readiness requests check structured output; each real review includes the task, actual committed diff, changed-file source, and baseline/candidate check excerpts. The response must explicitly identify the exact candidate commit, report complete supplied-change coverage, and include a findings array. Truncation, malformed JSON, partial coverage, invalid finding locations, unsupported binary/symlink/submodule changes, and candidate mutation never produce a clean review.

The current bounds are 24 changed files, 48,000 diff bytes, 40,000 bytes per changed source, 128,000 context bytes, and a 262,144-byte response. Oversized input is rejected rather than silently truncated. These limits do not establish that a selected model has a sufficient context window. Coverage refers to the supplied changes, not every behavior in the repository. Review response and coverage artifacts are stored beside the run evidence.

For Aider with Ollama, choose `ollama_chat/<loaded-model>` and optionally set **Coding endpoint override** to the Ollama server root, such as `http://127.0.0.1:11434`. For an `openai/<model>` compatible coding route, the override is typically a `/v1` base URL. Editor and reviewer make separate requests and may use different models; this does not prove their errors are statistically independent.

The execution profile shows endpoint locations, reviewer choice, check runtime, and memory policy. A loopback server can forward to cloud models; configuring it alone does not prove offline inference or zero cost. This release has fixture-backed verification of the workflow. A completed real model run and offline operation remain unverified until the relevant services and models are available.

The application directory, `.patchrecall/` data directory, existing branch names, namespaces, and saved executable paths retain their original identifiers. Existing configuration and history are not renamed or deleted.

## Start

Use Node.js 24 or newer. From this directory:

```powershell
rtk npm ci
rtk npm run doctor
rtk npm run setup:engines
rtk npm run dev
```

`npm run doctor` checks Node, Git, dependencies, the build, the data directory, the port, Python and Aider, the saved model and reviewer, credentials (presence only), Docker and WSL, and gives a one-line fix for anything that is not a pass. It stays offline unless you add `-- --live`, which sends one tiny request to a coding or review model running on this machine (never to a hosted one). In Engines, "Check all engines" does the same for local models and shows Ready only after the model answered; a hosted model is not called, so its row says Not checked. The root README has the full first-run steps. Each engine shows a support level in Engines: Core, Supported or Experimental.

Open http://127.0.0.1:3000/. RTK is the local command wrapper used on this machine; the application itself requires Node.js/npm, not RTK. For production, build with `npm run build` and start with `npm start`.

Configure provider keys in Connections, or keep provider and database credentials in the existing ignored `.env.local`. Do not overwrite a configured file with `.env.example`. Local recall needs no provider key or graph database. The Google graph route uses `GOOGLE_API_KEY`, `NEO4J_URI`, `NEO4J_USER`, and `NEO4J_PASSWORD`. The server aliases Google credentials to Aider's `GEMINI_API_KEY` when that variable is absent. Restart after environment changes.

Greptile authentication is separate. Run the configured CLI with `login --api-key` to store an organization key, or use browser login. Repository access must be enabled in its dashboard. The installed entry point is:

```powershell
rtk proxy node .\.engines\greptile\node_modules\greptile\dist\greptile.js whoami
```

Configure the coding, extraction, embedding, and reranking model IDs under **Engines**. Aider's Gemini identifier uses `gemini/<model>`; Graphiti's direct Google fields use the unprefixed model IDs. The current bridge requests 768-dimensional Google embeddings.

See [needed.md](needed.md) for prerequisites and current limitations.

## Connect a project

Use the **Add project** control beside **Projects**. Connecting performs local source inspection only: it does not contact AI providers, install dependencies, or run project scripts. You can connect and inspect source without model credentials, hosted review, graph memory, or configured checks.

**GitHub URL:** choose GitHub URL, paste a repository-root HTTPS URL, and select Clone & inspect. SSH-style GitHub URLs are normalized to HTTPS. Private clones use your existing Git credentials, without interactive prompts. The application does not accept credentials embedded in URLs. Managed clones are stored under `.patchrecall/repositories/`, and reconnecting the same URL reuses its checkout.

**Local Git folder:** enter the absolute Git repository-root path on the machine running the server. Connecting does not move, stash, commit, or erase your local edits. For a folder without Git, choose **Folder without Git** to inspect selected files and create a managed snapshot. ZIP imports and other Git hosts are not supported inputs.

The project overview separates source inspection, repair prerequisites, review access, graph recall, and publication. It shows the inspected starting revision, toolchain, and configured checks; a configured check is never labeled as passed. A project without checks remains inspectable, but a repair requires validation and committed source.

Connections are persisted under `imports` in the versioned local store. The interface polls durable operation IDs and records completion, failure, cancellation, or interruption on restart. Recent connections show recovery details; cancelling stops the active connection. Legacy `POST /api/projects` remains available; new clients use `POST /api/imports`, `GET /api/imports/:id`, and `POST /api/imports/:id/cancel`. `POST /api/projects/:id/inspect` refreshes source-only readiness.

Existing unversioned stores migrate on load without changing project IDs, memory namespaces, run evidence, or conventions. Old readiness needs an explicit recheck. Legacy managed checkouts have unknown ownership until verified; the app never treats the old managed flag alone as deletion authority. Interrupted staging is preserved on restart.

The app detects dependency setup and validation commands for common Node/npm/pnpm/Yarn, Python/uv, Maven, Gradle, Cargo, Go, .NET, and CMake projects. Detection is a suggestion, not proof of compatibility. Unknown layouts, monorepos, missing tests, native dependencies, and custom build tools can require commands in Repository settings.

Missing supported toolchains use a configured Docker image where available; Docker must already be installed and running. Images pull automatically on first execution. Node package managers can be provisioned through npm exec; Python/uv can provision Python 3.12 and an isolated worktree environment. The app does not silently install Docker or administrator-level host runtimes.

**Check readiness** explicitly checks committed HEAD, local tools or Docker, configured validation, the coding executable, Greptile account/repository configuration, Graphiti connectivity, and model settings. It can make small live requests for the shared Gemini configuration. **Inspect source** uses no model requests. Every repair repeats live access checks before editing, using its captured settings and its own readiness result. Other provider adapters report their unprobed access explicitly.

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

## Import a folder without Git

Choose **Add project → Folder without Git**, enter an absolute path on the server's machine, and inspect it. Review included files, deselect unwanted files, inspect exclusions and the detected execution plan, then create a separate copy. Import never runs setup, project scripts, or models. Review the resulting Project settings and execution profile before starting a repair. A folder with no detected checks can be inspected, but repair is blocked until a check is configured. Unsaved editor buffers cannot be imported.

The importer reads current on-disk contents, records file hashes and modes, copies selected source into `<data>/folder-snapshots/<snapshot-id>/source`, and initializes Git only there. Its sibling `manifest.json` records the original root, selection, exclusions, fingerprint and initial commit. Inspection expires after ten minutes and source changes invalidate it. Limits are 5,000 included files, 20,000 visited entries, 2 MiB per file, 50 MiB total and 24 directory levels; unreadable files, unsupported paths and exceeded limits block the import.

Built-in rules exclude `.git`/other VCS metadata, common dependency/build/cache directories, environment/credential filenames, recognized credential content, nested repositories, symlinks, junctions, special files and hard links. Excluded directories are not traversed. These rules do **not** interpret `.gitignore`, detect every secret, discover every external dependency, or make arbitrary source safe to execute. Inspect the preview. A manifest is metadata rather than a copy of excluded content. Snapshot Git uses forced staging, disabled hooks/global attributes and overriding attributes to preserve selected bytes, including CRLF.

**Import latest files** inspects the source again and requires confirmation of the matching project and its current snapshot. Reimport retains that project's ID, namespace, history and prior managed snapshots; it creates a new source revision instead of changing old runs. Unrelated roots receive separate namespaces. Run records retain the source snapshot used by their baseline.

For a candidate with passing checks tied to its commit, **Download changed files** exports a ZIP containing `candidate.patch` (including binary changes), `changed-files/`, the original `manifest.json`, and `changes.json` with additions/deletions, modes, hashes and review identity. No output from an uncommitted worktree is substituted for the candidate. Excluded/possible-credential candidate files, unsupported file types, invalid paths and excessive output are rejected.

After finishing a run, **Review & apply to original** is a separate explicit action. Every changed original must still match its imported hash (and mode on platforms supporting it); additions must have an unoccupied destination. Ordinary conflicts stop before any file changes. Apply rechecks paths, moves originals into `.automatecli-backup-<id>/`, and installs new contents without overwriting an occupied destination. The backup contains an intent record and result record. A late conflict or interrupted process can leave a partial apply: inspect the reported applied paths and backups before manual recovery. This is not a multi-file atomic transaction, a filesystem lock against concurrent editors, or a secure execution environment. No automatic merge, push, deletion of snapshots, or publication occurs.

HTTP endpoints: `POST /api/folders/inspect`, `POST /api/folders/import`, `GET /api/runs/:id/folder-export`, and `POST /api/runs/:id/folder-apply`. Mutations retain the local Host/Origin checks. Inspection tokens are process-local; restart requires a fresh inspection. Imported source and Git history persist in the data directory. Graceful shutdown cancels copying and waits for an in-progress apply; an abrupt termination may require recovery from the recorded backup.

## Verification commands

An opt-in real-engine check is available from the app directory:

```powershell
rtk proxy node --import tsx scripts/verify-live.ts
```

For phase 1's separate real Aider + model reviewer verifier, load suitable models and set `AUTOMATECLI_LIVE_EDITOR_MODEL` and `AUTOMATECLI_LIVE_REVIEW_MODEL`. Optional overrides are `AUTOMATECLI_LIVE_CODING_URL` and `AUTOMATECLI_LIVE_REVIEW_URL`. Then run:

```powershell
rtk proxy node --import tsx scripts/verify-local.ts
```

This verifier creates a temporary Git project with no remote, uses the actual Aider and model-review adapters with local-only journaling, checks the candidate independently, and preserves a report under `../deck/phase-1/live-verification.json`. It never substitutes fixture engines. Missing configuration reports `prerequisite_missing`; a successful endpoint run still does not prove network-disconnected operation.

It consumes provider requests, exercises the real HTTP workflow for a source question, bug, feature and refactor, and checks extra assertions against candidates. It uses disposable repositories and graph namespaces, cleans its graph records, and retains private local evidence. Hosted review may remain unavailable and is reported separately; a passing check is not a claim that every future query will succeed.

```powershell
rtk npm test
rtk npm run typecheck
rtk npm run build
```

Tests use real temporary Git repositories, clones, branches, worktrees, subprocesses, and HTTP with deterministic stand-ins for model/review services. Live clone, provider, database, and hosted-review checks must be reported separately. No completed model-backed workflow or quality improvement should be claimed from fixture tests.

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for upstream attribution.

## Two-role learning pipeline

The [model pipeline guide](experimental/learning/README.md) documents local quarantine capture from repair/review attempts, importing gradually gathered data, explicit curation, project-disjoint dataset releases, separate fixer/reviewer LoRA jobs, evaluation/promotion and budgeted local/API/native-account routing. Querying a model collects candidate evidence; it does not automatically update weights. The new structured fixer/reviewer adapters are configurable roles, and no newly fine-tuned weights or quality/cost improvement have been established yet. Training requires approved examples and a separately provisioned training environment. Learning capture can be disabled in Engines settings.

