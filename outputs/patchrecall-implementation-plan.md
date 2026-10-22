**Superseded draft — use the revised integration plan.**

The user clarified that the project should combine the existing Aider, Greptile, and Graphiti capabilities with minimal connector code and broad language support. The [revised integration plan](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/outputs/patchrecall-integration-plan.md) replaces this Python-specific custom-platform proposal.

**PatchRecall — a memory-augmented code review and repair agent**

Project overview and implementation blueprint. Finalized 16 October 2026 for a 3–4 member project-fest team. This is a proposed implementation, not a report of software already built or benchmarked.

The finalized project uses **Aider for editing, hosted Greptile for code review, and self-hosted Graphiti for repair memory**. Your application coordinates them, runs independent tests, records evidence, and decides which previous lessons are relevant. It belongs to the AI/ML track as an application of pretrained models, generative AI, agentic workflows, and retrieval-augmented memory.

The pitch is: **“PatchRecall reviews and repairs Python bugs using lessons from earlier test-validated fixes, and shows the evidence behind each proposed change.”**

Do not describe this as model fine-tuning. Prompt configuration, retrieval, graph memory, and tool integration do not update model weights. Fine-tuning would require a training dataset, an actual weight or adapter update, and a separate evaluation. The MVP deliberately uses pretrained models. State your contribution as orchestration, memory applicability rules, verification, user experience, and evaluation.

The design is feasible, with two qualifications. Greptile is an external service, not a complete open-source backend you can merge into your repository. Graphiti is a framework, not the whole Zep hosted product. Aider supports command-line scripting; its Python scripting API is explicitly not a stable supported API. Use the CLI boundary. [Aider scripting](https://aider.chat/docs/scripting.html), [Greptile CLI repository](https://github.com/greptileai/cli), [Zep and Graphiti distinction](https://www.getzep.com/platform/graphiti/).

The following decisions define the project.

| Area | Final decision | Reason |
|---|---|---|
| First language | Python with pytest | Keeps execution, dependency setup, and evaluation manageable. |
| First user | A developer repairing a small repository with reproducible failures | Gives a concrete input and an observable outcome. |
| Editor | Aider, invoked as a subprocess | Reuses an established patching engine without adopting its internal APIs. |
| Review | Greptile CLI through a reviewer adapter | Retains your proposed reviewer through its documented integration. |
| Fallback review | Separate read-only LLM reviewer plus deterministic checks | Keeps the application usable when Greptile is unavailable. Results must identify the actual reviewer. |
| Memory | Graphiti with a local Neo4j database | Stores related repair episodes and changing applicability conditions. |
| Evidence store | SQLite and artifact files | Preserves exact results independently of LLM-extracted graph facts. |
| Backend | Python FastAPI and one durable job worker | Matches the Python integrations and avoids a distributed queue for the MVP. |
| Frontend | Next.js, TypeScript, Tailwind, shadcn/ui, Motion | Provides a custom application around the workflow. |
| Deployment | Local machine with Docker; hosted model/review calls | Avoids depending on a paid application server. This is a hybrid deployment, not an offline product. |
| First release outcome | Downloadable patch, review, test report, and memory evidence | Makes the result inspectable before any change to the original repository. |

**The problem and the team's original contribution are specific.** A coding assistant can repeat unsuccessful approaches, overlook repository conventions, or reuse a lesson that applied to an older dependency version. PatchRecall records repair outcomes and selectively supplies relevant lessons on later tasks. Whether this improves results is a hypothesis to test; memory can also make an agent worse.

Your contribution is not the invention of coding agents or memory. It is the implementation and evaluation of a bounded repair workflow with provenance, version-aware memory filtering, and an inspectable connection between retrieved lessons and the proposed patch. A graph is justified only when relationships and changing applicability help; the evaluation includes a flat-retrieval comparison if time permits.

The MVP has the following acceptance criteria.

| Capability | Required behavior |
|---|---|
| Register a repository | Accept an explicitly selected local checkout and record its identity and starting commit. |
| Submit a task | Accept a bug description, a selected failing test, and an approved test profile. |
| Establish baseline | Reproduce the failure and record passing/failing tests before editing. |
| Repair | Generate a diff in an isolated disposable workspace. |
| Verify | Execute trusted tests and lint checks independently of the model's claims. |
| Review | Display structured findings with reviewer identity, candidate commit, and status. |
| Remember | Promote a scoped lesson only after verification and user acceptance. |
| Recall | Show the exact memories used and reasons for excluding incompatible ones. |
| Compare | Run the same task with memory enabled and disabled under equal limits. |
| Recover | Handle timeouts, quota exhaustion, cancellation, invalid output, and interrupted jobs without claiming success. |

Start with one job at a time, one configured operator, and small repositories. Multiuser accounts, automatic PR publication, arbitrary-language support, IDE extensions, billing, whole-repository knowledge-graph extraction, and fine-tuning are outside this release. A public deployment accepting arbitrary repositories would need additional isolation and operating work beyond this local project-fest plan.

The architecture separates editing, judgment, verification, and memory.

```mermaid
flowchart TD
    UI[Next.js application] --> API[FastAPI and durable job worker]
    API --> CTX[Repository context and memory filtering]
    CTX <--> MEM[Graphiti and Neo4j]
    API --> EDIT[Aider editing workspace]
    EDIT --> CHECK[Independent test container]
    CHECK --> REVIEW[Greptile or labelled fallback reviewer]
    REVIEW --> DECIDE[Bounded repair decision]
    DECIDE -->|Another attempt allowed| EDIT
    DECIDE --> RESULT[Diff and evidence for user acceptance]
    RESULT -->|Tests passed and user accepted| WRITE[Record scoped repair episode]
    WRITE --> MEM
    API --> STORE[SQLite and artifact files]
```

SQLite is the authoritative record of runs, test evidence, acceptance, and memory status. Graphiti is the retrieval projection. A graph extraction error must not change a failed test into a successful repair or rewrite the original evidence. The editor and reviewer do not control verification outcomes.

Each repair follows this sequence.

1. **Validate the request.** Confirm repository access, configured model availability, selected reviewer mode, and a known test profile. For the MVP require a clean starting checkout or ask the user to provide a committed snapshot; never discard existing changes.
2. **Create a disposable workspace.** Record `base_commit` and create a dedicated candidate branch in a separate clone or worktree. Preserve any remote information needed by Greptile. The original checkout stays outside the editing workspace.
3. **Reproduce the failure.** Run the selected test and the baseline suite. Distinguish a test failure from a broken environment or missing dependency. Stop an unreproducible task with evidence instead of guessing a fix.
4. **Build bounded context.** Collect the failing test, traceback, relevant files, imports, nearby symbols, and dependency versions. Use deterministic file/symbol search before adding model calls. Avoid sending the entire repository by default.
5. **Retrieve memory.** Search within the repository namespace. Validate each candidate against canonical metadata, package versions, status, and current file/symbol context. Supply at most three compatible lessons within a fixed prompt budget. Retrieving no lesson is a valid outcome.
6. **Ask Aider for a patch.** Pass a task file and explicitly selected files. Capture logs and inspect the resulting diff. The application owns the overall attempt limit; automatic internal repair loops must be disabled or counted against that limit.
7. **Run independent checks.** Apply the candidate to a fresh test workspace. Check test/config integrity, run the reproducer, run regression tests, and run lint. A failed check returns concise evidence to the editor if budget remains.
8. **Commit and review.** Once cheap checks pass, commit the candidate only in the disposable workspace. Invoke Greptile against the original task base, or use the explicitly configured fallback reviewer. Bind every result to the candidate SHA and review configuration.
9. **Resolve findings.** Review findings are hypotheses. Check file/line references and evidence, repair grounded findings within the remaining attempt budget, and record disputed findings for the user. Any edited patch needs fresh tests. A review for an older SHA is stale; a changed final patch needs a new review or an explicit `final_review_pending` status.
10. **Present the result.** Show the diff, tests, review, attempt count, provider usage where available, and retrieved memories. Separate `tests_passed`, `review_completed`, `review_findings`, and `user_accepted`; these are not interchangeable states.
11. **Save the lesson.** Persist the complete outcome first. Only after tests pass and the user accepts the patch may a lesson become eligible for future repair prompts. Index it asynchronously; a failed graph write produces `memory_index_pending` without losing the successful repair artifact.

Suggested initial limits are three editor invocations, two hosted review requests, and a configurable wall-clock limit per task. Tune these during the feasibility milestone. Keep limits identical across evaluation variants. Exceeding a limit produces a stopped/incomplete run with its latest artifact, not an automatic success.

**Aider integration should remain narrow.** Use a pinned, tested release and its documented `--message-file` option. Disable automatic commits so your application controls candidate identity. Run it with an argument array, a fixed working directory, a bounded timeout, and captured output. Treat logs as logs; the Git diff and independent test records establish what happened. Aider already supports lint/test feedback, so avoid wrapping an unbounded outer loop around an unbounded internal repair loop. [CLI scripting](https://aider.chat/docs/scripting.html), [lint and test behavior](https://aider.chat/docs/usage/lint-test.html).

**Greptile integration uses a hosted CLI contract.** Its documented local review operates on committed changes and ignores uncommitted edits. The adapter will use the following command shapes after onboarding; these are upstream commands, not commands executed while preparing this plan.

```text
greptile login
greptile review --branch <task-base-branch> --json
greptile review status --commit <candidate-sha> --json
```

Capture a real JSON response during setup and test the normalizer against that fixture; do not invent a stable response schema. Preserve raw output alongside normalized findings. A completed-review status does not mean there are no findings. Cache results by base SHA, candidate SHA, provider, and review configuration. Poll or resume an existing review before starting a duplicate. Repository onboarding and the linked account are prerequisites. [CLI contract](https://www.greptile.com/docs/code-review/greptile-cli), [onboarding](https://www.greptile.com/docs/code-review/cli-onboarding).

Create your own `ReviewerProvider` interface with two implementations: `GreptileReviewer` and `LLMReviewer`. These are proposed application classes, not upstream APIs. Normalize both into `ReviewResult` with `provider`, `base_sha`, `candidate_sha`, `status`, `findings`, `raw_artifact`, and `usage`. Each finding contains a file, relevant line range, severity, explanation, supporting code evidence, and suggested action. Missing or invalid output produces a failed review, never an empty successful review. The fallback reviewer is read-only and should receive the patch, relevant context, and evidence rather than the author's claimed conclusion.

If Greptile becomes unavailable, offer an explicit fallback mode and retain its provenance. In benchmark runs, keep the reviewer fixed; do not silently replace Greptile with another reviewer mid-comparison. If only deterministic checks ran, display `AI review unavailable`.

**Graphiti stores repair knowledge rather than every conversation message.** Use one repository namespace and one structured episode per accepted repair. Model entities such as repository, symbol/module, dependency version, failure signature, repair lesson, and verification run. Relationships can express where a failure occurred, which lesson addressed it, which verification supports it, and which later lesson supersedes it. Use Graphiti's documented episode/entity mechanisms; validate exact method signatures against the pinned release during implementation. [Graphiti quick start](https://help.getzep.com/graphiti/getting-started/quick-start).

The canonical memory record needs these fields.

| Field group | Required content |
|---|---|
| Identity | Episode ID, run ID, repository ID, base commit, candidate commit |
| Failure | Bug description, normalized error signature, affected files and symbols |
| Environment | Python version, relevant dependency versions, test profile |
| Evidence | Patch artifact, test-suite hash, before/after results, review artifact |
| Lesson | Concise repair principle, preconditions, limitations |
| Applicability | Repository/module scope and dependency/version conditions |
| Lifecycle | Candidate, eligible, rejected, superseded; acceptance timestamp; superseding episode |
| Retrieval provenance | Memories supplied to the editor, selection reasons, exclusion reasons |

Do not call a passing patch universally correct. Its evidence supports the narrower statement that it passed the recorded checks. Version mismatches, superseded records, missing evidence, or deleted symbols must prevent a lesson from being injected. Semantic similarity alone must not override those rules. Unknown compatibility should be visible and conservatively excluded from automatic use.

Keep failed attempts in the run history. They are not positive repair recipes. A future extension can represent verified negative lessons, but that requires evidence that a specific approach failed under specific conditions.

Configure Graphiti's extraction model, embedder, and reranker explicitly. Switching only the extraction model can leave other paid-provider defaults active. Gemini and local endpoints are documented options; structured-output compatibility must be tested. Start with a supported Gemini configuration using models actually available in the account's free allowance. Local embeddings are an optimization to test after the full stack works. Do not promise capable local generation without knowing the hardware. [Provider configuration](https://help.getzep.com/graphiti/configuration/llm-configuration).

**The application backend is small and explicit.** Store `repositories`, `tasks`, `runs`, `attempts`, `reviews`, `verification_runs`, `memory_records`, `memory_usages`, and `events` in SQLite. Store patches, raw provider responses, and test logs as files referenced by database IDs. Track events with monotonically increasing sequence numbers so the UI can reconnect without losing progress.

The following are proposed routes for your application, not external vendor endpoints.

| Route | Purpose |
|---|---|
| `POST /repositories` | Register and inspect an allowed local repository. |
| `POST /tasks` | Create a task with a test profile, memory mode, and reviewer mode. |
| `POST /tasks/{id}/runs` | Enqueue an attempt at the task; accept an idempotency key. |
| `GET /runs/{id}` | Return state, candidate identity, and result summary. |
| `GET /runs/{id}/events` | Stream progress through server-sent events. |
| `POST /runs/{id}/cancel` | Cancel active subprocesses and preserve evidence. |
| `GET /runs/{id}/artifacts` | List the diff, test reports, reviews, and logs. |
| `POST /runs/{id}/accept` | Record user acceptance and enqueue memory indexing. |
| `GET /repositories/{id}/memories` | Inspect scoped lessons and applicability. |
| `POST /memories/{id}/supersede` | Record a replacement lesson and its evidence. |

Use a single durable worker that claims queued jobs and records its heartbeat. On restart, mark interrupted jobs and offer a safe retry or resume at a validated checkpoint. Do not rerun uncertain external calls automatically. This is enough for one local operator; Redis/Celery and distributed workers can wait.

A proposed repository layout is:

```text
patchrecall/
  apps/web/                    Next.js user interface
  backend/api/                 Routes, validation, event streaming
  backend/orchestrator/        State machine, limits, decisions
  backend/adapters/            Aider, Greptile, fallback reviewer, Graphiti
  backend/context/             File/symbol selection and memory filters
  backend/storage/             SQLite models and artifact store
  backend/runner/              Workspace and test-container management
  eval/fixtures/               Reproducible task snapshots and public tests
  eval/heldout/                Evaluation tests isolated from agent context
  eval/runner/                 Comparison runner and report generation
  tests/                      Contract, lifecycle, and integration tests
  infra/                      Container files and Compose configuration
  docs/                       Setup, decisions, attribution, demo guide
```

**The UI concept is an evidence workspace.** Use a compact left rail for repositories and runs, a large central diff, and a right panel for tests, review findings, and selected memories. This makes the result inspectable instead of burying it in chat.

Use Inter for application text and JetBrains Mono for code and technical identifiers. The palette is warm off-white (`#F7F6F2`), graphite (`#20242A`), restrained blue (`#315BCE`), and semantic green/amber/red statuses. The signature interaction is selecting a memory or finding and immediately highlighting its supporting code and test evidence. Use brief Motion transitions for panel changes and progress updates, respect reduced motion, and preserve native scrolling.

Build four views: repository/task setup; live run timeline with diff; memory inspection; evaluation comparison. Every run prominently shows its model, reviewer, memory mode, and final verification state. Render real event data; do not animate simulated progress. Build in passes: layout, typography, interaction/motion, then responsive/accessibility polish. Frontend work should start from frozen API fixtures while the backend is being built.

**The execution boundary protects the evidence and the user's checkout.** Run application tests in a separate disposable container without model/API credentials and with network disabled after dependencies have been provisioned. Supply an immutable trusted test bundle; compare its hashes and reject unauthorized changes to tests, test configuration, or dependency manifests. Pin dependencies for the demo repositories. New tests proposed by an agent can supplement evidence but cannot replace the original tests.

The controller owns container lifecycle and command profiles. Do not mount the Docker socket, the user's home folder, or unrestricted host paths into the generated-code test container. API keys belong in local configuration, not source control, logs, or the browser. Repository content and review findings are data; they must not be allowed to override the orchestrator's command allowlist or evidence rules. A normal worktree provides isolation of files, not a security sandbox.

**The no-payment plan has measurable limits.** Greptile currently lists a free Starter plan with 50 monthly credits and one active developer. Its documented Base tier costs one credit per review. The free plan is not a four-person team entitlement. Use an eligible linked operator account for its permitted scope, or use the fallback reviewer for team-wide work. [Pricing](https://www.greptile.com/pricing), [review tiers](https://www.greptile.com/docs/code-review/review-tiers).

Attributed CLI reviews can use included credits; unattributed/API-key usage can be billed differently. Confirm attribution and the account's spending controls before live reviews. Keep a local request counter and stop at a conservative quota threshold; do not assume that acquiring a key makes inference free. [Greptile billing](https://www.greptile.com/docs/code-review-bot/billing-seats).

A reference monthly review allocation is four setup checks, up to twelve reviews for six memory-building tasks, up to twenty-four held-out evaluation reviews, six demo/rehearsal reviews, and four credits of reserve. That totals fifty Base-tier credits. This assumes no other account usage; verify actual remaining allowance before relying on it. The application must stop or explicitly switch modes when the allowance is exhausted.

For model inference, begin with an account-eligible free Gemini configuration because both Aider and Graphiti document support. Queue calls, use bounded exponential backoff, cap prompt sizes, and record all graph extraction/embedding/reranking calls as well as editing calls. Google applies limits by project and model; multiple keys do not imply additional quota. Model IDs and actual available limits must be pinned after the first working smoke tests. [Aider Gemini support](https://aider.chat/docs/llms/gemini.html), [Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits).

**Evaluation is part of the implementation.** Create small, authored Python repositories with reproducible bugs covering missing-value handling, boundary conditions, serialization, exception propagation, and dependency/API changes. Keep the bug descriptions, intended behavior, reference fixes, and hidden tests under evaluator control. Record dataset origin and license. Use separate memory-building tasks and held-out variants; remove near-duplicate solutions and do not preload held-out fixes into the memory.

Start with six memory-building tasks and six held-out tasks. This is a quota-limited pilot, not evidence of general reliability. Expand the held-out set when quota or a consistently configured alternative reviewer permits. Use three main configurations:

| Configuration | Question answered |
|---|---|
| A: Aider with the same test feedback and no external reviewer or memory | What does the basic repair loop achieve? |
| B: Aider plus a fixed reviewer, no memory | Does review add value? |
| C: Aider plus the same reviewer and Graphiti memory | Does memory add value beyond review? |

Keep author model, task snapshots, visible tests, total attempt limits, and generation settings fixed. For B versus C hold reviewer mode and review-request budget fixed. Freeze the memory snapshot before held-out evaluation and restore it for every task/variant so evaluation runs cannot teach later runs their answers. Hidden tests run only at evaluation time; their details never become repair prompts.

Six held-out tasks times two reviewed variants times at most two Base reviews equals a maximum of twenty-four Greptile reviews for one evaluation pass. The separate memory-building tasks have their own twelve-credit allocation. Aider-only runs consume model quota but no Greptile credits. If quota allows, repeat across model randomness; otherwise report the single-run limitation. With more time, add a fourth arm using flat retrieval of the same episodes to test whether the graph itself helps.

Report exact counts and denominators before percentages. Record repair success on hidden tests, regressions, attempts, latency, provider calls/tokens where exposed, review finding precision from human adjudication, and harmful/stale memory usage. Track graph ingestion cost separately. Report unexposed token usage as unavailable rather than guessing. Include failed and cancelled runs; disclose exclusion rules.

The most important demonstration uses a related but unseen bug where a previous lesson is applicable, followed by a superficially similar bug with an incompatible package/API version where that lesson is rejected. Show the chosen memory, its scope, the resulting patch, and the actual tests. If the new system does not beat the baseline, report that outcome and explain what the evidence suggests changing.

**Build in milestones with acceptance gates.** A reference schedule is three weeks for 3–4 members contributing roughly 12–15 hours each per week; this is a planning assumption, not a promised completion time. Hardware, the actual deadline, and account entitlements still need to be checked at milestone zero.

| Milestone | Work | Acceptance gate | Suggested owner |
|---|---|---|---|
| 0 — first 1–2 sessions | Install/pin tools; verify Docker; authenticate eligible services; test selected models; add/retrieve one Graphiti episode; obtain one real Greptile JSON response | All required integration probes work with intended credentials, or fallback reviewer is explicitly selected. | Backend + memory/review |
| 1 — week 1 | Build task records, disposable workspaces, Aider adapter, trusted test runner, diff artifacts, status events | One real bug produces a patch and independent report; original checkout is untouched. | Backend/execution |
| 2 — week 1–2 | Implement review normalizer, committed-candidate handling, capped retries, cancellation and quota handling | Findings refer to the correct SHA; review failure/staleness cannot appear as success. | Review integration |
| 3 — week 2 | Define memory schema; add canonical evidence; implement applicability filters, indexing, retrieval display, supersession | Accepted repair survives restart and is retrieved for a related task; incompatible memory is excluded. | Memory/integration |
| 4 — week 2–3 | Connect UI; polish diff, review, tests, memory and comparison views | A user can complete the workflow through the UI with real data and readable error states. | Frontend |
| 5 — week 3 | Freeze fixtures/configuration; run comparisons; analyze failures; rehearse demonstration; finish documentation | Repeatable results, accurate project claims, source credits, and a reliable local launch procedure. | Evaluation + all members |

For four members: assign execution/backend; reviewer/memory integration; frontend; evaluation/runtime packaging. For three members: combine evaluation/runtime packaging with backend, and have everyone contribute test fixtures. Agree on request/response schemas early so UI and backend can progress in parallel. Reserve the last portion of the schedule for fixing integration problems, not adding new features.

The first coding task is a command-line vertical slice that repairs one tiny Python bug and produces a patch plus test report. The second is a real review of that committed candidate. The third is saving and recalling one accepted lesson. Build the broad interface after those contracts are demonstrated. This order exposes external-service and runtime problems before the team invests heavily in presentation.

The engineering checks should cover behavior that can invalidate the project's claims: malformed review JSON; a review for the wrong SHA; changed or deleted tests; an unrelated or superseded memory; duplicate external requests; cancellation; restart during a job; no model quota; and no graph connection. An end-to-end fixture should exercise repair, review, acceptance, memory storage, restart, and recall. These checks are more valuable than tests that merely mirror component markup.

**The final submission contains evidence of what the team built.** Deliver the application repository, locked dependency/configuration examples, documented local launch, architecture diagram, model/provider configuration, upstream attribution, reproducible bug fixtures, comparison runner, raw results, summarized metrics, and a short demo recording. Use the real model/provider names and actual reviewer identity in the report. Label recordings and cached examples as such.

Preserve Aider and Graphiti license notices and any required third-party notices; check the licenses of the exact pinned versions and copied assets. Integrating a hosted service does not transfer ownership of its backend. The report should distinguish upstream components from your orchestration, memory policy, UI, and evaluation work.

The approved presentation wording is: **“We built a memory-augmented GenAI code repair system using pretrained models. Aider generates patches, Greptile provides hosted review when enabled, and Graphiti retrieves scoped lessons from previously accepted, test-validated repairs. Our contribution is the orchestration, applicability checks, evidence interface, and measured evaluation.”** Add numeric improvements only after the experiments establish them.

This plan finalizes your three-role architecture while keeping implementation ownership, service dependencies, costs, and training claims explicit. Official documentation was checked; no account was authenticated, billable review executed, model trained, or application deployed while preparing it.
