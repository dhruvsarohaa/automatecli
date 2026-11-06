# AutomateCLI: architecture and verification guide

**Code snapshot:** `4cd021ddcdeca2ef3743d239bba0d727fb930b7d`

**Snapshot date:** 23 October 2026, 11:19:50 +05:30 (05:49:50 UTC)

**Documentation review date:** 23 October 2026

The reference sections below describe the committed snapshot above. The integration behavior in the following section supersedes conflicting baseline descriptions. Code takes precedence over this guide and older plans.

## Integration: questions, checked changes and unavailable services

- `Api.handle` accepts `kind: "ask" | "change"` on `POST /api/runs`, defaulting to change. Questions require at least three characters; changes require ten. `Workflow.create` retains a source commit and separate worktree for either mode. (`patchrecall/server/api.ts :: Api.handle`; `patchrecall/server/workflow.ts :: Workflow.create`)
- Ask mode skips setup/check execution, hosted review and graph-memory writes. The Aider ask chat receives bounded committed-source excerpts plus relative paths. The workflow rejects tracked or visible untracked modifications before saving `run.answer`. It does not claim tests passed. Context is bounded; unsupported conclusions must remain unknown. (`patchrecall/server/engines/question.ts :: repositoryQuestionContext, questionAnswer`; `patchrecall/server/engines/aider.ts :: AiderRepairEngine.repair`)
- Change mode retains the baseline/candidate checks and immutability guards. `reviewPolicy` defaults to required. Explicit best-effort policy can retain a checked candidate after hosted-review failure, with `reviewError`, an empty `reviewedSha`, and a skipped review phase. Finishing keeps diagnostic evidence; accepting a convention is rejected. The verified-memory timeline excludes these candidates. (`patchrecall/server/workflow.ts :: Workflow.cycle, Workflow.action`; `patchrecall/server/memory-timeline.ts :: buildMemoryTimeline`)
- Readiness uses a live Aider/LiteLLM nonce response for coding access. Google REST probes now cover memory models only; they do not reject a coding model based on a different API route. Memory requests retry three total attempts with 2s/4s delays. Exhausted transient memory failures can continue only with `PATCHRECALL_ALLOW_EMPTY_MEMORY=1`; permanent model/credential failures remain blocking. (`patchrecall/server/readiness.ts :: googleAccess, retryTransient, memoryFailure, checkReadiness`)
- Graphiti receives `NEO4J_DATABASE` when configured; otherwise the bridge lets Neo4j select the authenticated home database rather than guessing from a hostname. A Gemini-key alias is supported. Greptile readiness uses the actual review environment. (`patchrecall/server/env.ts :: memoryEnvironment, greptileEnvironment`; `patchrecall/python/memory_bridge.py :: main`)
- `scripts/verify-live.ts` is an explicit real-engine HTTP verification harness for explanation, bug, feature and refactor cases. It runs independent candidate assertions and reports hosted review separately. Stored evidence and a successful past invocation do not guarantee future provider availability. (`patchrecall/scripts/verify-live.ts :: cases, post`)

**[UNKNOWN]** Hosted Greptile review for repositories without the required account connection remains an external permission boundary. No universal task-success guarantee is made.

Unlabelled implementation statements are grounded in the cited repository-relative `path :: symbol`. **[INFERRED]** marks an interpretation; **[UNKNOWN]** marks a gap. Historical records and stored results are not fresh live verification.

## Purpose and source map

AutomateCLI is a local code-change workbench: connect a Git repository, capture a committed baseline, run checks, recall project memory, ask Aider to edit a candidate, validate/review it, and record outcomes or an accepted convention. Its adapters orchestrate pretrained engines; no training or fine-tuning occurs in this workflow. The coding model comes from settings, so display names such as “HF/Open-Weights Engine” do not establish the model/provider actually used. (`patchrecall/server/workflow.ts :: Workflow.create, Workflow.cycle, Workflow.action`; `patchrecall/server/engines/aider.ts :: AiderRepairEngine.repair`)

**[UNKNOWN] Current live service availability and reliable completion of the Aider → Greptile → Graphiti chain.** Adapter implementations, fixture tests, readiness responses and historical completed records do not establish those properties.

| Concern | Source and symbols |
| --- | --- |
| Server and HTTP boundary | `patchrecall/server/index.ts :: server, app`; `patchrecall/server/api.ts :: Api.handle, localRequestAllowed` |
| Repository connection/detection | `patchrecall/server/projects.ts :: RepositoryConnector, inspectProject, autoConfigure, detectToolchain` |
| Workflow and readiness | `patchrecall/server/workflow.ts :: Workflow`; `patchrecall/server/readiness.ts :: checkReadiness, googleAccess` |
| Processes and environment | `patchrecall/server/process.ts :: execute, git, redact`; `patchrecall/server/env.ts :: projectEnvironment, aiderEnvironment, greptileEnvironment, memoryEnvironment` |
| Host/Docker setup and checks | `patchrecall/server/project-execution.ts :: executeProject` |
| Engine adapters | `patchrecall/server/engines/aider.ts :: AiderRepairEngine`; `patchrecall/server/engines/greptile.ts :: GreptileReviewEngine`; `patchrecall/server/engines/graphiti.ts :: GraphitiMemoryEngine` |
| Review contract / graph protocol | `patchrecall/server/review.ts :: parseReview`; `patchrecall/python/memory_bridge.py :: main` |
| Durable state / memory journal | `patchrecall/server/store.ts :: Store`; `patchrecall/server/memory-journal.ts :: MemoryJournal` (not `server/memory/journal.ts`) |
| Overview, history, timeline | `patchrecall/server/project-overview.ts :: buildProjectOverview`; `patchrecall/server/history-summary.ts :: compareRuns, formatRunOutcome`; `patchrecall/server/memory-timeline.ts :: buildMemoryTimeline` |
| Browser UI | `patchrecall/src/components/workspace.tsx :: Workspace, Status, RunPanel, JournalStatus` |
| Offline substitutes | `patchrecall/server/engines/fixtures.ts :: FixtureRepairEngine, FixtureReviewEngine, FixtureMemoryEngine`; `patchrecall/tests/fixture-engine.mjs` |
| Evaluation | `evaluation/harness.mjs :: runAider, evaluateCondition, generateReport`; `evaluation/results.json` |

The npm manifest pins Next.js `16.4.2`, React/React DOM `19.3.1`, and Motion `14.3.0`; it also declares Radix primitives, IBM Plex fonts, Tailwind, Zod, TypeScript and tsx. Manifest declarations are not installed-runtime checks or current upstream-version claims. (`patchrecall/package.json :: dependencies, devDependencies`)

## Repository and run lifecycle

`RepositoryConnector.connect` accepts a local path or GitHub URL. `githubUrl` restricts remote input to HTTPS github.com repository URLs without embedded credentials, query or fragment. Managed clones live under application data; project namespaces derive from local folder identity. `autoConfigure` reads committed repository files to detect setup/check commands; detection alone is not a passing check. (`patchrecall/server/projects.ts :: RepositoryConnector.connect, RepositoryConnector.clone, githubUrl, inspectProject, autoConfigure`)

`Workflow.create` reserves one execution slot, reads committed HEAD, snapshots settings/check plan/runtime, creates a fixed `patchrecall/base-<prefix>` comparison branch and a candidate branch/worktree, and stores run artifacts outside the candidate root. Original uncommitted changes are excluded. (`patchrecall/server/workflow.ts :: Workflow.create, Workflow.busy, Workflow.artifacts`)

| Phase ID | Implemented work |
| --- | --- |
| `prepare` | Create clean candidate worktree; execute configured setup. |
| `diagnose` | Run baseline checks and preserve actual outputs, exits, execution errors, observations and commit/tree identity. |
| `recall` | Run readiness, then search primary memory using task and baseline-failure evidence. |
| `edit` | Invoke repair with task, baseline evidence, recalled facts and retry feedback. |
| `validate` | Commit candidate, run checks, confirm unchanged HEAD and clean candidate status. |
| `review` | Invoke review against candidate and fixed comparison branch. |
| `remember` | Journal outcome, then allow explicit convention acceptance/finish. |

Evidence: `patchrecall/server/workflow.ts :: Workflow.create, Workflow.checks, Workflow.cycle, Workflow.action`.

Nonzero baseline exits are retained failure evidence and do not themselves block editing. Passing baselines allow feature/refactor tasks. Execution errors and setup/baseline mutations of tracked source block the run. `assertBaselineSource` checks HEAD and tracked differences; it does not prove every untracked file is unchanged. (`patchrecall/server/workflow.ts :: Workflow.checks, Workflow.assertBaselineSource, Workflow.create`)

Setup and baseline checks precede readiness. At this snapshot, readiness blockers and primary memory-search exceptions block the run; `Workflow.create` has no automatic empty-context fallback. (`patchrecall/server/workflow.ts :: Workflow.create, Workflow.launch`)

Ordinary candidate validation failures are journaled as diagnostics and retried within the shared `maxAttempts` budget. Check execution errors, candidate mutations, unexpected tool commits and a missing diff block progress. Review findings lead to `awaiting_fix` and require explicit `fix` to retry. Zero findings lead to `awaiting_memory`. Outcomes are journaled before either decision. (`patchrecall/server/workflow.ts :: Workflow.cycle, Workflow.action`)

`finish` journals the outcome and marks completed while preserving candidate worktree, commit, patch and evidence. It does not merge or push. `remember` saves an explicit convention. Both check that the reviewed SHA/clean tree still match. `cancel` aborts and preserves generated changes. Finishing with findings is supported, so completed does not alone mean zero findings. (`patchrecall/server/workflow.ts :: Workflow.action`)

The two former “Discard” buttons now read **Finish (keep evidence)**; their handlers remain `onAction("finish")`. The associated explanation and tooltip state that finishing keeps the candidate and recorded evidence. The status helper still contains legacy Discard action metadata; the displayed awaiting-memory tooltip is corrected locally in the UI. (`patchrecall/src/components/workspace.tsx :: RunPanel, Status, finishExplanation`; `patchrecall/server/status.ts :: getRunStatusInfo`)

Run statuses: `running`, `awaiting_fix`, `awaiting_memory`, `completed`, `blocked`, `failed`, `cancelled`. Phase statuses: `pending`, `running`, `done`, `failed`, `skipped`. (`patchrecall/server/types.ts :: RunStatus, Phase`)

## Engine contracts

### Aider

The adapter writes context/task/history/config files under run artifacts and invokes the configured command/prefix with these added flags:

```text
--config <empty-config>
--no-auto-lint --no-auto-test
--model <configured-model>
--message-file <task-file> --read <context-file>
--chat-history-file <history-file> --input-history-file <input-history-file>
--yes-always --no-auto-commits --no-dirty-commits --no-gitignore
--no-check-update --no-suggest-shell-commands --no-pretty --no-stream
--analytics-disable --exit
```

It adds no `--file`. Configured prefix arguments can still add flags. Aider runs on the host in the candidate worktree; a nonzero exit fails repair. Its readiness method only runs `--version`, which does not prove successful model access or editing. (`patchrecall/server/engines/aider.ts :: AiderRepairEngine.repair, AiderRepairEngine.checkReadiness`)

### Greptile

Invocation is configured prefix plus `review --branch <comparisonBranch> --json`, in the candidate worktree. JSON stdout is saved separately from combined output; the adapter checks comparison-branch and candidate stability. (`patchrecall/server/engines/greptile.ts :: GreptileReviewEngine.review`)

`parseReview` requires a findings/comments array (including supported nested or top-level array forms), rejects invalid JSON/malformed finding text, and rejects any reported status outside its completed-state allowlist. It checks a response SHA when present, combines populated arrays and deduplicates by file/line/body. There is no confidence sorting. An omitted response SHA is not independent confirmation of commit identity. Contract constant: `3.6.2`. (`patchrecall/server/review.ts :: parseReview, GREPTILE_CONTRACT_VERSION`)

Readiness checks account output, repository remote and CLI configuration. Successful preflight remains a warning because actual entitlement is checked at review submission. Legacy status text asserts a pushed branch requirement, but the adapter does not establish a universal rule. The supplied audit reports that installed CLI 3.6.2 builds its diff locally; that installed behavior was not reverified in this task. **[UNKNOWN] Universal remote-push requirements and current service entitlement.** (`patchrecall/server/engines/greptile.ts :: GreptileReviewEngine.checkReadiness`; `patchrecall/server/status.ts :: getRunStatusInfo`; supplied historical audit)

### Graphiti

The Node adapter launches configured Python with `python/memory_bridge.py`, sends stdin JSON containing operation/namespace/settings/payload, and reads the last `PATCHRECALL_RESULT=` line. Missing/unsuccessful results and nonzero exits fail the request. Bridge operations are `health`, `search`, `remember`, `delete`; there are no app-level Graphiti CLI search/save flags. (`patchrecall/server/engines/graphiti.ts :: GraphitiMemoryEngine.request`; `patchrecall/python/memory_bridge.py :: main`)

Search is namespace-scoped, requests 12 results, excludes invalidated/tombstoned facts and returns at most eight after filtering. Diagnostics use `__diagnostics`. Remember uses stable episode IDs when supplied. Health checks database connectivity and optionally writes/removes a probe node; it does not prove extraction/retrieval or future quota. (`patchrecall/python/memory_bridge.py :: main`)

Repair/review selections resolve through the registry. The default Workflow constructs Graphiti memory directly rather than resolving the stored memory registry selection. (`patchrecall/server/workflow.ts :: Workflow.constructor, Workflow.getRepairEngine, Workflow.getReviewEngine`; `patchrecall/server/memory.ts :: GraphitiMemory`)

## Readiness, environments and execution boundaries

Readiness checks repository, toolchain, validation configuration, engines and model settings. Gemini access checks four model identifiers; optional live probes make small text and 768-dimensional embedding requests, with an extra extraction-model text request when needed. Other provider combinations defer request verification to execution with a warning. Probe success does not guarantee later quota or structured extraction. (`patchrecall/server/readiness.ts :: checkReadiness, googleAccess`)

`env.ts` loads optional `.env`/`.env.local` from its search directories, ignores parse errors, and aliases Google to Gemini when needed. (`patchrecall/server/env.ts :: searchDirs, loadEnvFile loop, key alias`)

| Builder | Environment passed |
| --- | --- |
| `projectEnvironment` | Allowlisted OS/home/toolchain/cache/certificate variables; no provider API keys. Home/config access remains. |
| `aiderEnvironment` | Google/Gemini, OpenAI and Anthropic keys when present; no OpenRouter. The model argument does not select keys. |
| `greptileEnvironment` | Greptile key when present plus CI/telemetry flags. |
| `memoryEnvironment` | Neo4j URI/user/password and selected provider key; no `NEO4J_DATABASE` although Python reads it. Gemini memory passes `GOOGLE_API_KEY`. |

Evidence: `patchrecall/server/env.ts :: projectEnvironment, aiderEnvironment, greptileEnvironment, memoryEnvironment`; `patchrecall/python/memory_bridge.py :: main`.

`execute` inherits parent environment unless `inheritEnv: false` is explicit. Actual repair/review/memory, Git helpers and project checks disable inheritance; several readiness calls and cloning do not. **[INFERRED]** Scoping is call-site-specific, not an application-wide isolation guarantee. Redaction handles known secret-like environment values and key patterns, not every personal identifier/path. (`patchrecall/server/process.ts :: execute, git, redact`; adapter call sites above; `patchrecall/server/projects.ts :: RepositoryConnector.clone`)

`executeProject` supports both setup and checks on host or Docker. Docker drops capabilities, enables no-new-privileges, limits PIDs/CPUs/memory (`2g`), and mounts a writable candidate at `/workspace`. It has no read-only-root flag; host Aider remains outside Docker. **[UNKNOWN] Rootless Podman compatibility.** (`patchrecall/server/project-execution.ts :: executeProject`; `patchrecall/server/workflow.ts :: Workflow.create, Workflow.checks`; `patchrecall/server/engines/aider.ts :: AiderRepairEngine.repair`)

## Durable state and memory

Data defaults to `patchrecall/.patchrecall`, overridable with `PATCHRECALL_DATA_DIR`. State/backups, run artifacts, worktrees and `memory-journal` use that data directory. `.engines` separately supplies executable/configuration defaults. (`patchrecall/server/store.ts :: getDataRoot, defaults`; `patchrecall/server/workflow.ts :: Workflow.create, Workflow.artifacts`; `patchrecall/server/memory-journal.ts :: MemoryJournal.directory`)

`Store.save` serializes operations within an instance, uses a per-operation filesystem lock, fsyncs a temporary file, renames it over state, and attempts backups retaining five. Validation is shallow at top level. Corrupt state is quarantined; a valid backup is sought, otherwise defaults are used. Locks older than 30 seconds can be reclaimed even with a live PID. These mechanisms do not establish deep validation or multi-process transactional updates. (`patchrecall/server/store.ts :: Store.save, Store.saveInternal, Store.acquireLock, Store.load, Store.quarantineCorruptState, validateStoreSchema`)

Startup turns persisted running records into blocked and reconciles evidence. `Workflow.shutdown` has a deadline helper, but server signal handlers do not call it: they abort controllers, stop polling, close the server, save state and exit. They do not await that helper's complete task cleanup. (`patchrecall/server/store.ts :: Store.load`; `patchrecall/server/workflow.ts :: Workflow.recoverInterrupted, Workflow.shutdown`; `patchrecall/server/index.ts :: signal handlers`)

`MemoryJournal.capture` fsyncs the full local payload before external save. Stable IDs support replay, but receipt files mutate after attempts, so it is not an immutable append-only log. Invalid records are quarantined. Verified classification requires reviewed SHA, nonempty passing checks, zero findings and non-diagnostic requested kind; otherwise it uses the project's `__diagnostics` namespace. Verified means those configured criteria, not universal correctness or merged code. (`patchrecall/server/memory-journal.ts :: MemoryJournal.capture, MemoryJournal.write, MemoryJournal.entries`)

Sync failures remain pending locally. Delay is `min(3600000, 30000 * 2^min(attempts, 7))` milliseconds after incrementing attempts (60 seconds after the first failure). Polling is every 60 seconds; automatic retries stop at eight attempts. Forced flush retries pending entries with current settings. (`patchrecall/server/memory-journal.ts :: MemoryJournal.sync, MemoryJournal.flush, MemoryJournal.start`)

Known limitations:

- Convention edit updates only local `run.memoryNote`, not graph or journal. (`patchrecall/server/api.ts :: Api.handle, memory/edit route`)
- Timeline `conv-<runId>`/`outcome-<runId>` display IDs differ from graph fact UUIDs. Delete suppresses graph errors, records a tombstone, and may clear a local note. The local timeline ignores tombstones, so an outcome can remain visible. (`patchrecall/server/api.ts :: Api.handle, memory/delete route`; `patchrecall/server/memory-timeline.ts :: buildMemoryTimeline`)
- Pinning orders local UI only. Reuse counts use source/text/SHA heuristics, not causal proof that a fact improved repair. (`patchrecall/server/memory-timeline.ts :: buildMemoryTimeline`)
- Overview reads current working-tree README/package scripts and separately reports HEAD; it does not read committed content for the displayed SHA. (`patchrecall/server/project-overview.ts :: buildProjectOverview`)

## Browser and API

Views are Workbench, Project memory, Run history, Engines & attribution; no separate Repositories view. `Workspace.refresh` fetches full `/api/state`, every 1200 ms while running or 5000 ms while memory is pending. JournalStatus separately polls every 8000 ms. The lightweight endpoint exists but is not this refresh path. (`patchrecall/src/components/workspace.tsx :: Workspace.refresh, Workspace effects, JournalStatus`; `patchrecall/server/api.ts :: lightweightState`)

The server binds `127.0.0.1`, default port 3000. Host must match exactly. GET permits absent or matching Origin; mutations require matching Origin and JSON content type. Body limit is implemented as 100,000 text characters, not a proven byte bound. Errors usually return 400 `{ error }`; explicit missing-resource responses use 404. (`patchrecall/server/index.ts :: hostname, port, server`; `patchrecall/server/api.ts :: localRequestAllowed, body, Api.handle`)

There are **23 explicit method/path combinations**, counting aliases separately and `/runs/compare` separately from `/runs/:id`. All routes below are under `/api`. Request limits/required fields are defined by the Zod schemas; response outlines are not complete JSON examples. (`patchrecall/server/api.ts :: Api.handle, settingsSchema, projectSchema`)

| Method | Path | Request / response outline |
| --- | --- | --- |
| GET | `/state`, `/state/lightweight` | `StoreData`; lightweight path/query truncates diff/check output. |
| GET | `/engines`, `/engines/attribution` | `{ registered, attributions, notices, current }`. |
| GET | `/runs/compare?a=<id>&b=<id>` | `{ runA, runB, contrast }`; missing IDs 400, absent run 404. |
| GET | `/runs/:id` | Full run. |
| GET | `/runs/:id/patch` | Text patch download. |
| GET | `/projects/:id/overview` | Project overview object. |
| GET | `/projects/:id/memory/timeline` | `{ timeline, stats }` derived locally. |
| GET | `/memory/journal` | `{ saved, pending, records }`. |
| GET | `/environment` | Env-file location and named-key presence booleans, not values. |
| POST | `/health` | `{ engines }`; not full repair proof. |
| POST | `/settings` | Full settings schema; `{ ok: true }`. |
| POST | `/projects` | Exactly one `{ path }` or `{ url }`; project (201 new/200 existing). |
| POST | `/projects/:id/prepare` | Optional redetect/probeModel/probeGraphWrite; readiness. |
| POST | `/projects/:id` | Name/baseBranch/setup/checks/optional runtime; updated project. |
| POST | `/projects/:id/memory/pin` | `{ id, pinned }`; success and pinned IDs. |
| POST | `/projects/:id/memory/edit` | `{ id, note }`; success/runId/local note. |
| POST | `/runs` | `{ projectId, task }`, task 10–12,000 chars; run (201). |
| POST | `/runs/:id/action` | `{ action: "fix" \| "remember" \| "finish" \| "cancel", note? }`; run. |
| POST | `/memory` | `{ projectId, query, scope?: "verified" \| "diagnostics" }`; `{ facts }`. |
| POST | `/memory/sync` | Forced flush, blocked during active workflow; summary. |
| POST | `/memory/delete` | `{ projectId, uuid }`; graph errors suppressed as above. |

## Run and verify

These are manifest commands, not claims that every command was executed here. From `patchrecall/`, use the workspace's RTK command prefix:

```text
rtk proxy npm ci
rtk proxy npm run dev
rtk proxy npx tsc --noEmit --incremental false
rtk proxy npx tsx --test tests/history-summary.test.ts tests/status.test.ts
rtk proxy npm test
rtk proxy npm run build
rtk proxy npm start
```

`dev` runs `tsx server/index.ts`; start adds `--production` and expects a prior Next build. `npm run setup:engines` modifies installations/configuration; use the prepared installation in a shared-engine worktree instead. (`patchrecall/package.json :: scripts`; `patchrecall/server/index.ts :: app`; `patchrecall/scripts/setup-engines.mjs`)

The snapshot contains **65 `test(...)` declarations across ten files**: boundaries 5, diagnostics 3, engines 4, workflow 17, repositories 6, store 4, status 9, history-summary 10, project-overview 4, memory-timeline 3. These are static counts, not pass results. Workflow tests write `test-results/browser-state.json`; generated output should not enter source commits. Fixture engines and tier1 exercise offline orchestration, not real service availability. (`patchrecall/tests/*.test.ts :: test declarations`; `patchrecall/tests/workflow.test.ts :: browser-state write`; `patchrecall/scripts/tier1.ts`; `patchrecall/server/engines/fixtures.ts`)

For live wording verification, run this worktree's app/data, complete a disposable-repository task until awaiting_memory, and inspect both Finish buttons, their tooltips, the status tooltip and convention explanation. Select **Finish (keep evidence)**, confirm completed status, and confirm candidate SHA/worktree/patch remain accessible. Inspect receipts separately: completion can coexist with pending graph sync. This is a procedure, not a claim that it ran here. (`patchrecall/src/components/workspace.tsx :: Status, RunPanel`; `patchrecall/server/workflow.ts :: Workflow.action`; `patchrecall/server/memory-journal.ts :: MemoryJournal.sync`)

Real integration experiments should use a disposable repo and unique disposable graph namespace, retaining check/review/candidate/receipt evidence and cleaning up only records they created. No current real-engine availability, graph write, production build or live browser verification is claimed by this documentation change.

## Evaluation and historical evidence

The harness invokes Aider directly, bypassing app Workflow, Greptile and Graphiti. Its memory condition supplies curated `metadata.memory` text. No-memory/memory arms use up to three visible-test feedback attempts; Aider-alone uses one. `runAider` returns a success flag that `evaluateCondition` ignores. Hidden tests are copied into the same repo visible to the editor; tracked test changes are checked afterward. **[INFERRED]** This is a limited Aider prompt/feedback experiment, not an isolated held-out benchmark or full three-engine comparison. (`evaluation/harness.mjs :: runAider, setupWorktree, evaluateCondition, checkTestWeakening`)

`evaluation/results.json` has 36 stored records. Recounted hidden-test passes:

| Stored condition | Hidden passes | Rate |
| --- | --- | --- |
| `aider_alone` | 7/12 | 58.3% |
| `automatecli_no_memory` | 8/12 | 66.7% |
| `automatecli_with_memory` | 7/12 | 58.3% |

These are counts of committed records, not reproduced live outcomes. They do not support the old 91.7% claim or establish a memory benefit. The template header names gemini-3.5-flash while its parity statement names gemini-3.8-flash; the harness constant is gemini/gemini-3.5-flash. **[UNKNOWN]** Per-trial historical model/execution provenance cannot be established from those conflicting report statements alone. (`evaluation/results.json :: condition, hiddenPassed`; `evaluation/harness.mjs :: MODEL, generateReport`)

The parent audit reports original saved-state recall failures (HTTP 429/503) before editing and one completed record. That private state was not accessed or revalidated here. Those are supplied historical observations, not independently confirmed reliability or committed test evidence. **[UNKNOWN]** Current token lifetime, long-term Aura limits, multilingual interference and repeatable complete-chain reliability remain unverified.

## Verification of this documentation change

This rewrite is grounded in source inspection and static recounts at the named snapshot. Its UI companion changes only labels and associated explanation/tooltip wording. On 23 October 2026, `npx tsc --noEmit --incremental false` passed, and the selected history-summary/status tests passed 19/19 using tsx. An earlier typecheck caught an invalid status comparison in the wording patch; that comparison was removed before the passing final check. No historical installation/build/integration success output is presented as a current result. These checks do not verify real engines or the rendered browser interface.
