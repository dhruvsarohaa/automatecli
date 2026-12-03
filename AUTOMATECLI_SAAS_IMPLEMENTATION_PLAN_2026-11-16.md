# AutomateCLI SaaS implementation plan
Date: 16 November 2026  
Status on 28 November 2026 (IST). **P1 and the standalone-local P2 exit are complete. P3, P4 and P6 are in progress.** Packages 3.1–3.4 have local foundation evidence. Package 3.5 has a local budget and usage ledger with redacted global budget monitoring. Package 3.6 has compiled service entry points, readiness and reconciliation telemetry. Installed runners on Windows and Ubuntu WSL passed live Git and non-Git repair, explicit exact-candidate apply and simulated-model recovery after a partial apply. The hosted console enrolled an installed Windows runner and queued a privately staged live repair after an explicit configuration review. The runner reported the outcome and applied the checked candidate after local approval. The owner reaffirmed the **₹0 operating cap**. P0's hosted feasibility and business decisions remain open. Live ingress, complete hosted customer flows, broader real-model reliability, sandbox isolation and release qualification remain open.
Source: [SaaS gap audit](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/AUTOMATECLI_SAAS_GAP_AUDIT_2026-11-16.md)

**Target:** a production service supporting both a hosted dashboard with a customer-local runner and fully hosted repairs. Preserve the existing standalone local workflow while adding the service.

**Recommended sequence:** stabilize the current engine, separate execution from service state, then qualify local recovery, capacity and a current model on existing hardware. Hosted foundations and the cloud runner remain a funded future stage under the confirmed US$0 operating budget. The plan maps all 31 audit gap groups to implementation packages and measurable exit conditions.

## 1. Product contract and implementation defaults

The initial production promise is: a customer can connect a supported repository, choose where execution occurs, request a bounded change, receive checks and review tied to its exact candidate, retain the evidence, and explicitly approve delivery or a draft PR. Unsupported inputs and unsuccessful repairs have clear outcomes.

| Decision | Recommended starting scope |
| --- | --- |
| Customers | Multiple isolated customer workspaces; initially one owner per workspace. Model membership/roles now; team invitations and enterprise SSO can follow. |
| Execution | Both local and cloud runners by production release. Internal milestones may qualify one before the other. |
| Repositories | GitHub and customer-local Git; local non-Git folders remain a local-runner capability with conflict-aware apply. Cloud repairs require an authorized remote source. |
| Toolchains | Qualify Node/npm first, using representative JS/TS repositories. Other detected toolchains remain explicitly unqualified until their integration matrix passes. |
| Model routes | Qualify an available local model after installation/capacity checks. Cloud API qualification is deferred until funded. Fix the exact model/version and hardware before each evaluation series. |
| Local source privacy | Upload operational metadata by default. Source, task text, diffs and logs need an explicit sharing policy. Standalone local use remains possible without signing into the SaaS. |
| Changes to repositories | Separate candidate workspaces; original source stays untouched until a customer-approved apply or publication action. |
| PRs | Draft PR and follow-up support under the customer's authorized GitHub identity. Include external fork contributions in qualification; unsupported repository permissions produce a clear refusal. |
| Memory | Durable local outcome history retained. Cloud history is tenant-scoped. Graph recall and training stay off by default and outside the promised quality improvements. |
| Supported size | Keep existing bounded review/import limits until larger workloads are evaluated; preflight them before expensive execution. |
| Commercial model | Start with capped usage and clear BYOK/platform-paid separation. Add subscriptions or credits before accepting paid customers. |

These are planning defaults, not new changes to users' settings. The owner confirmed a **US$0 operating budget** on 16 November 2026. Prioritize standalone local execution using existing hardware/storage and an available local model; no paid hosting, sandbox subscription or platform-funded model calls fit this cap. Customer count, business country and hosted adoption remain unconfirmed. The earlier US$100 scenario is superseded. Hosted architecture below is a deferred design requiring funding and qualification; free tiers or trial credits do not establish a sustainable production service.

## 2. Architecture and tradeoffs

Keep TypeScript, Next.js, React and the useful workflow code. Start with a modular hosted API plus worker processes in the same repository. Preserve the current local entry point. Introduce a separate hosted entry point with authentication from its first exposed route.

| Concern | Recommended implementation |
| --- | --- |
| Hosted UI/API | Existing Next.js UI, a separate Node/TypeScript hosted API entry point, shared domain logic and Zod contracts. |
| Metadata | Managed PostgreSQL with explicit tenant keys, transactions, version checks and row-level protection where appropriate. |
| Queue | PostgreSQL authoritative job/lease ledger with transactional outbox, locally qualified in 3.2 using ADR 0002's fallback. No separate broker or pg-boss dependency is required for this bounded profile. |
| Artifact storage | Private S3-compatible object storage; checksums, tenant-scoped authorization and short-lived downloads. |
| Identity | Managed authentication/OIDC. Use a provider adapter and server-validated sessions; avoid implementing password security. Select the provider in 0.2. |
| GitHub | GitHub App repository grants plus the customer authorization needed for fork/PR actions. Validate third-party-fork permissions in a spike. |
| Secrets | Managed encryption/key service for cloud secrets; OS credential vault for the local runner. No process-global tenant credentials. |
| Cloud execution | Managed microVM sandbox service behind a SandboxProvider interface. Qualify its filesystem, network, credential and cleanup guarantees; ordinary setup/check containers are insufficient for hostile workloads. |
| Local execution | Versioned runner CLI/service using outbound TLS, local policy enforcement and durable receipts. Ollama runs on that machine. |
| Billing | Stripe is the default candidate for subscriptions/credits; verify merchant-country availability before integrating. Maintain an internal usage ledger independently. |
| Operations | Structured redacted logs, OpenTelemetry-compatible traces, queue/provider metrics, alerts and a reproducible container deployment. |

A PostgreSQL-backed queue avoids adding a separate broker during the first release. Keep a queue interface so capacity requirements can justify a change later. A managed sandbox reduces the burden of building a secure execution platform, but adoption depends on the isolation spike passing. Vendor SDKs, versions, regional availability and costs must be checked during implementation; this plan does not assume a purchased account or a particular undocumented API.

```mermaid
flowchart LR
  UI["Hosted Next.js dashboard"] --> API["Hosted API: identity, tenants, approvals"]
  API --> DB["PostgreSQL: jobs, leases, usage, receipts"]
  API --> OBJ["Private artifact storage"]
  LOCAL["Customer-local runner"] -->|"Outbound TLS: lease, events, reconnect"| API
  LOCAL --> OLLAMA["Local Ollama / approved model route"]
  WORKER["Cloud supervisor"] --> DB
  WORKER --> BOX["Disposable sandbox: Git, edit, setup, tests, review"]
  BOX --> GATEWAY["Scoped model / dependency egress"]
  WORKER --> OBJ
  PUB["Trusted publication worker"] --> DB
  PUB --> GH["Customer-authorized GitHub"]
```

The supervisor and publisher do not execute customer build scripts. All untrusted Git/toolchain/editing activity stays within its intended execution boundary. Publication consumes an approved immutable candidate and validated metadata. There is no automatic cloud fallback when a customer selected local execution.

## 3. Contracts to agree before building both runners

**Execution ports.** Extract interfaces for RunRepository, ProjectRepository, ArtifactStore, SecretResolver, ModelClient, GitProvider, CheckExecutor and RunEventSink. Adapters implement those operations for standalone-local and hosted execution. Replace direct mutation of shared Store arrays gradually; do not write a PostgreSQL adapter that merely saves the whole JSON snapshot.

**Immutable job envelope.** Include protocol version, tenant/workspace ID, project and run IDs, attempt ID, runner assignment, repository snapshot/base SHA, local repository alias or authorized remote source, permitted paths, immutable settings/policy version, configured check plan, model route, input/output limits, deadline and budget reservation ID. Use secret references rather than secret values. Local absolute paths stay in the runner's registry.

**Lease and event protocol.** Every lease has an expiry and increasing fencing token. State changes and uploads require the current token. Events have monotonically increasing sequence numbers and deduplication IDs. The server accepts duplicate delivery without duplicate state transitions; a stale worker cannot finish a reassigned job. Use outbound long polling and bounded uploads first; WebSockets can follow if measured responsiveness warrants them.

**Evidence.** Record base/candidate SHA and tree hash, commands and exit/error state, check-plan digest, reviewer identity and reviewed SHA, integrity flags, scan/advisory provenance, artifact hashes, model/runtime version and policy version. Mark provenance as platform-executed or customer-runner-reported. A signed local receipt authenticates the reporting runner; it does not prove that the owner of that machine could not alter its tests.

**Verification versus execution.** Keep job lifecycle separate from the verdict. A completed job may be verified, need attention, blocked, or have no proposed change. Existing skipped/best-effort review must never become a clean-review result through migration.

**Approval and publication.** Approval binds candidate identity, target repository/base/head, user identity, policy result, exact message/body and expiry. Never silently transfer evidence to a reauthored commit: prepare the final publish commit before final checks/review, or repeat them if its identity changes. Durable intent plus reconciliation provides effectively-once external effects; do not promise exactly-once network delivery.

**Minimum hosted records.** Tenants, users/memberships, repository grants/projects, runners, runs/attempts, job leases/events, evidence/artifacts, approvals/publication operations, secrets, budget reservations/usage, webhook deliveries, deletion/export jobs and audit events. Enforce tenant ownership on joins and foreign keys, not just individual lookup methods. Partition cache keys and object paths by tenant; object prefixes are not authorization.

## 4. Milestones and work packages

Package status is recorded below. Each package should become a small reviewed change or a short series of changes with the listed acceptance evidence. File locations marked “new” are proposed unless the package is complete.

| Package | Status | Acceptance evidence |
| --- | --- | --- |
| 0.1 — Preserved baseline | Complete | Clean source export, locks, hashes and original Git state retained; reproduced 525 tests with 524 passing and the known navigation failure; baseline typecheck/build passed. |
| 0.2 — Architecture/commercial decisions | Engineering records delivered; acceptance open | Six ADRs, versioned register and validated cost worksheet, revised for the confirmed US$0 budget. Customer count and business country remain open. [ADR 0007](docs/decisions/0007-zero-spend-staging-services.md) selects a named Cloudflare Tunnel on `automatecli.dhruvsaroha.space`, Auth0 Free sign-in and a GitHub App on a test repository, and defers cloud isolation (P5). |
| 1.1 — Candidate eligibility/integrity | Complete | Shared evidence gate, integrity receipts and generated/Verify/publication/follow-up regressions. |
| 1.2 — Contribution policy | Complete | Both audit bans, incomplete policy reads, stale approvals, conditional/ambiguous permission and DCO/CLA regressions. |
| 1.3 — Resumable publication | Complete | Durable intent, exact final-SHA checks/review, approval digest/expiry, disposable-remote failure recovery, guarded push and resumed follow-up previews. |
| 1.4 — Dependency evidence | Complete | Source/advisory provenance, persisted stale/unavailable attempts, frozen baseline/candidate proof and bundled host/Docker runner capability. Actual offline Windows checker passed; Docker wiring used explicit command stand-ins. |
| 1.5 — Project drafts/navigation | Complete | Project-specific drafts and metadata; production browser recovery checks at 1280 px and 390 px. |
| 1.6 — State recovery | Complete | Nested schema-3 validation, preserved migration/corrupt copies, valid backup recovery, visible write failures and process ownership with close/reopen interleaving regression. |
| 2.1 — Execution/storage ports | Complete | Explicit local adapters, sealed admission configuration, detached entity CAS, scoped secrets/preflight/readiness and CLI/evaluation compatibility; clean full suite and browser checks passed. |
| 2.2 — Job/event/evidence/approval contracts | Complete | Strict versioned schemas, trusted scopes/grants, fencing/replay, bounded confirmed artifacts, pinned Verify target and exact human approval; 84 protocol tests and clean full suite passed. |
| 2.3 — Phase/apply recovery | Complete | Durable stage/path journals, bounded source identity and conservative restore guards; all 17 termination cases, folder/identity regressions and recovery browser checks passed. |
| 2.4 — Capacity/scheduling | Complete | Effective context/output budgets, cross-process leases and local-tool gateway; 10 capacity tests and clean full suite passed. Current loaded 4K/advertised 32K context recorded. |
| 2.5 — Current local-model pilot | Complete — descriptive smoke scope | Frozen real repair has matching candidate/check/complete-review SHA. Six exploratory cases have truthful outcomes; all failures retained. Offline dependency fixture only; broader quality remains unqualified. |
| 3.1 — Identity/tenancy/transactional persistence | Complete — local foundation scope | Separate loopback-only API, fresh introspection/current membership, PostgreSQL ownership/RLS/role guards, per-row revisions and atomic audit updates. 806 passing tests across verified source-compatible revisions; actual PostgreSQL 18.6 and final typecheck/build passed. Live managed provider and artifact byte/signed-grant qualification remain deferred. |
| 3.2 — Durable scheduling/leases/delivery | Complete — local foundation scope | Atomic admission/quota/reservation/outbox, fencing, bounded fairness, cancellation and conservative retry/reconciliation; 204 fresh tests plus 668 preserved source-compatible tests, typecheck/build passed. Actual owned-process termination and failed-stop capacity retention covered. |
| 3.3 — Scoped secrets/artifacts/model egress | Complete — local injected-provider scope | Encrypted/versioned/revocable secrets, confirmed private bytes, exact provenance/fences, one-use grants, quota-safe crash cleanup and pinned HTTPS egress. 332 fresh tests plus 668 source-compatible historical tests; clean production audit, build and all three desktop/mobile browser suites passed. Managed providers remain deferred. |
| 3.4 — Trusted publication | Complete — local foundation scope | Native Git and a simulated GitHub provider qualified. A GitHub App adapter (scoped installation tokens, live snapshots, draft PRs and HTTPS exact-commit push) passed against a loopback fake and is off unless enabled. A live publisher worker publishes approved operations through the GitHub App and passed the installed-runner journey against the fake. Real-repository qualification, live review feedback and external forks remain open. |
| 3.5 — Metering and budget enforcement | Local ledger and model boundary qualified | Native PostgreSQL verified simultaneous reservations, tenant and global caps, replay, cancellation, unresolved usage and the paid stop. Maintenance reports a worker-only global budget snapshot and warns on cap breaches, unresolved charges needing reconciliation and above-maximum receipts. Live provider billing and compute/storage adapters remain unqualified. |
| 3.6 — Staging and operational visibility | In progress | Compiled API, migration and maintenance entry points plus health probes and redacted events. The compiled API delivered exact confirmed artifact bytes through local TLS with current identity and one-use download grants. The digest-pinned Linux image passed migration, maintenance and non-root readiness checks against disposable PostgreSQL. The cold backup tool creates a checksum manifest for both stores and emits structured failure events. External TLS, managed backups and external alert delivery remain open. |
| 4.1 — Device enrollment and connectivity | Local transport qualified | Windows Credential Manager and Ubuntu WSL Secret Service, certificate-verified HTTPS, workspace-bound pairing, revocation, reconnect, fencing and event replay. External ingress qualification remains open. |
| 4.2 — Local execution permissions and privacy | In progress | Installed Windows and Ubuntu WSL runners execute staged repairs under a pinned Git/model/check policy. The default profile keeps evidence local. Explicit opt-in shares a verified text diff and bounded evidence and resumes an interrupted transfer on the same lease. Both platforms exercised non-Git partial-apply recovery. Wider toolchain profiles and production storage remain open. |
| 4.3 — Packaging, updates and diagnosis | In progress | The integrity-verified launcher passed install, active and idle updates, rollback, corrupt-release handling, expired credentials and data-preserving uninstall on Windows and Ubuntu WSL. Ubuntu WSL exercised OS-vault enrollment and removal across processes. Doctor checks the Git and Node profile and verifies the local Ollama model digest. Linux distributions outside this WSL environment remain unqualified. |
| 4.4 — Full customer journey | In progress | The Windows browser-issued device passed installed enrollment, configuration review and browser queueing for a privately staged live Git repair, hosted status and explicit local apply. Both installed Windows and Ubuntu WSL runners also exercised approved Git evidence sharing and metadata-only folder conflict protection. Browser approvals in the local PostgreSQL/Git fixture produced a simulated draft and approved a feedback-based update to that same draft. Provider signup, the combined live-model and live GitHub journey, and broader model and repository coverage remain open. |
| 6.1 — Hosted customer flows | In progress | An operator-token session opens an authenticated workspace console. Desktop and mobile Chromium exercised scope changes, device presence, pairing-code issuance, run history, expiry and revocation. Writers can review and queue an exact, operator-provisioned local runner template and inspect workspace usage. Members can download workspace metadata. Owners can request deletion with typed confirmation and receive a pending purge receipt. The console supports exact-candidate draft creation and update previews, separate approval and publication status through the injected local service. An Auth0 identity mode verifies tenant-signed tokens, registers sessions only for enrolled accounts and supports immediate sign-out. The API serves its own console bundle with PKCE sign-in, and operators enroll accounts with a command instead of SQL. Live tenant qualification remains open. Customer-managed repository and template setup, and deletion completion remain open. |
| 6.2 — Billing and entitlements | In progress | The workspace shows settled platform charges, unused reservations, unresolved cost and separately counted customer-funded receipts from the real ledger. The local run review exposes its zero platform charge before admission. Provider billing, entitlements and payment lifecycle qualification remain open. |
| 6.3 — Data lifecycle and restore | In progress | Scoped exports use one database snapshot. Owners can export verified artifact bytes in a ZIP and request deletion that fences member and runner access. The local purge removes tracked files and workspace rows after reconciliation and retains the receipt. The cold restore checks the database and artifact manifest, migration history, recovered bytes and independent deletion journal. Opt-in maintenance expires confirmed evidence after 30 days and registered cold backups after 35 days. Pending publication holds and unregistered backups are preserved. Tenant-wide aggregation, external stores, scratch and diagnostic retention, and managed failover remain open. |
| 6.4 — Releases, monitoring and support | In progress | The compiled service records queue delay, reconciliation backlog, identity-provider latency, global budget health and publication progress without job, tenant, repository or identity identifiers. Maintenance warns about stalled or unreconciled publications. The hosted model client records route, outcome and provider latency per call; the API does not yet route model calls through it. Members can download a redacted execution attachment for one job. The compiled API passed a simulated identity outage and a failed migration followed by a clean retry. Warnings and errors can be sent to a Discord, Slack, ntfy or JSON webhook with rate limits and redaction, and a public-exposure check runs against the compiled API. Cross-release API rollback, live alert delivery, a connected hosted model gateway and production support coverage remain open. |
| 7.1 — Deterministic acceptance matrix | In progress | Node test discovery includes nested unit and PostgreSQL integration suites. The production suite retains its isolated build-and-install command. Production npm, Greptile CLI and the patched Graphiti Python environment passed advisory scans. The installed Aider environment has unresolved advisories. The exact Linux/amd64 hosted runtime passed the container smoke test, and Docker Scout reported zero high or critical findings for it. The scan still reported 30 findings at other or unspecified severities. The build-stage base and complete candidate qualification remain open. |
| P5 and 7.2–7.4 | Open; P5 deferred by ADR 0007 | Cloud isolation, independent security review, load and quality qualification, and release approval remain outstanding. |

The first batch passed **534/534 tests with none skipped**, typecheck, production build and desktop/mobile browser checks on a clean candidate source export. Its [implementation report](docs/implementation/2026-11-16-first-batch.md), [source verification](integration-audit/saas-2026-11-16/source-verification.json) and [test log](integration-audit/saas-2026-11-16/candidate-tests-final.log) retain that historical evidence.

The second batch passed **590/590 tests with none skipped**, typecheck, production build and both browser suites at 1280 px and 390 px on clean candidate manifest revision 5. See the [second-batch report](docs/implementation/2026-11-16-second-batch.md), [source verification](integration-audit/saas-2026-11-16-second-batch/source-verification.json), [full test log](integration-audit/saas-2026-11-16-second-batch/candidate-tests-final.log) and [checksum summary](integration-audit/saas-2026-11-16-second-batch/verification-summary.json). **P1's deterministic exit is met.** Package 0.2 and production gates remain outstanding. No live-model, real GitHub, actual Docker/cloud-isolation or hosted-service qualification is implied.

### P0 — Freeze the baseline and decisions
Dependencies: none. Output: reproducible starting point and launch contract.

**0.1 — Preserve and reproduce the audited working tree.**  
Record HEAD, existing staged/unstaged/untracked work, dependency locks and audit reproductions. Identify which Claude changes belong to the product before assembling the release branch; preserve unrelated work and private local data. Convert the important disposable reproductions into regression fixtures during P1. Capture the initial 525-test baseline and failing navigation assertion without relabeling them as current successful tests.

Acceptance: a clean checkout of the intended source set can install, typecheck, test and build; all new contribution/security modules are included. No existing history/settings/source is discarded.

**0.2 — Record architectural and commercial decisions.**  
Create short decision records for the support matrix, workspace ownership, runner trust/privacy, auth/storage/sandbox vendors, region, quotas, pricing and recovery objectives. Time-box the sandbox and GitHub external-fork feasibility checks. Record estimates for fixed hosting, model tokens, sandbox minutes, storage and egress before provisioning production.

Acceptance: each decision has an owner, chosen default and a failure alternative. Infeasible providers are replaced before their adapters are built.

**Records delivered on 16 November 2026:** [six ADRs and decision register](docs/decisions/README.md), [cost worksheet](docs/decisions/cost-worksheet.md) and [source catalog](docs/decisions/sources.md). The owner confirmed US$0 available for operations. Use existing local resources first; paid hosted alternatives remain deferred comparisons. Ten invited users and India-first users remain planning assumptions, not confirmed customer or business-country inputs. Live sandbox/GitHub/provider qualification remains open; no provisioning or spend was authorized or performed.

### P1 — Close the current workflow defects
Dependencies: 0.1. Output: a stable standalone engine before service extraction.

**1.1 — Unify candidate eligibility and integrity guards.** Covers D01, D07.  
Change [patchrecall/server/verification.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/verification.ts), [patchrecall/server/workflow.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/workflow.ts), [patchrecall/server/verify-integrity.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/verify-integrity.ts) and [patchrecall/server/contribution.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/contribution.ts). Define one policy-aware candidate-eligibility result with explicit blockers. Apply it to generated changes, Verify, publication/update and accepted outcomes. Add test-runner configuration changes and skipped tests to integrity review; keep semantic limitations explicit.

Acceptance: missing/mismatched check SHAs, review errors, weakened/deleted tests and incomplete review cannot yield an eligible candidate. Valid added regression tests still work. Test both normal publication and follow-ups; preserve diagnostics for rejected candidates.

**1.2 — Correct contribution-policy classification.** Covers D02.  
Update [patchrecall/server/contribution-policy.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/contribution-policy.ts) and its tests. Preserve evidence; distinguish banned, permitted-with-conditions, unknown and unreadable policy results. Detect explicit bans phrased with “if.” Ambiguity requires a visible human decision; a read failure must not silently imply permission.

Acceptance: both audit sentences are blocked; genuinely conditional permission is represented accurately; policy changes invalidate a stale publication approval. Confirm conventional-commit/DCO/CLA handling remains consistent.

**1.3 — Make publication and follow-up resumable.** Covers D03, D04.  
Refactor [patchrecall/server/contribution.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/contribution.ts), [patchrecall/server/contribution-status.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/contribution-status.ts) and related [patchrecall/server/api.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/api.ts) routes. Persist operation intent and stable commit identity before effects. Track prepared, branch-confirmed, PR-confirmed and complete stages, with a reconciliation-required outcome for ambiguous network failures. Refresh remote head and PR state; support reopened PRs and stale/resolved feedback.

Acceptance: inject failure before/after commit preparation, push, PR creation and local save; retry converges on one intended PR/commit. Remote branch movement cannot be overwritten or mistaken for the tested revision. A changed approval restarts validation as required. No automatic force push.

**1.4 — Make dependency evidence source-bound and executable in both runtimes.** Covers D05, D06.  
Change [patchrecall/server/security-scan.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/security-scan.ts), [patchrecall/scripts/audit-check.mjs](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/scripts/audit-check.mjs), API integration and scan UI. Store lockfile hash/source revision, scanner/version, advisory snapshot, last attempt and last successful result. Treat unsupported/malformed scans as unavailable. Package the finding-specific checker as a runner capability so container/cloud paths do not depend on an inaccessible host script.

Acceptance: changed lockfile, failed rescan and restart retain accurate stale/unavailable status. A security repair must demonstrate the finding at baseline and its resolution on the candidate, or explicitly fail that verification. Record advisory-database changes so disappearance from a refreshed advisory feed is not misrepresented as proof of a code fix.

**1.5 — Fix repository-bound drafts and navigation.** Covers D08, D09.  
Update [patchrecall/src/components/workspace.tsx](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/src/components/workspace.tsx), timeout/error directions and the stale test. Keep drafts keyed by project, including task, finding identity and follow-up parent; remove invalid references when a project disappears. Use a shared route label/link for recovery directions.

Acceptance: switching among two projects preserves each correct draft and never submits another project's security/follow-up metadata. A browser test follows the timeout recovery link to the real setting. Required tests are green.

**1.6 — Validate and recover local state safely.** Covers D10.  
Change [patchrecall/server/store.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/store.ts) to validate nested versioned records before migration/use, surface backup failures, and refuse a second writer to a live standalone store. Keep a recoverable copy before migration; preserve unknown/newer versions and explain compatibility errors.

Acceptance: null/malformed runs, truncated JSON, invalid commands and interrupted migrations restore or show recoverable errors without silent reset. Backup restoration works; a second process cannot overwrite the live owner's state.

**P1 exit:** D01–D10 regression scenarios pass, typecheck/build pass, original-checkout preservation is demonstrated and publication failure tests use disposable remotes. No GitHub mutation is needed for deterministic tests.

**Exit achieved on 16 November 2026:** all six packages are complete and the second-batch acceptance evidence above passes. Retain the documented manual-reconciliation, advisory-scope and state-recovery limits during subsequent service extraction.

### P2 — Extract the execution core and establish real-model evidence
Dependencies: P1. Output: reusable core, local adapter and versioned contracts.

**2.1 — Introduce execution/storage ports incrementally.**  
Start around [patchrecall/server/workflow.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/workflow.ts), [patchrecall/server/project-execution.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/project-execution.ts), [patchrecall/server/credentials.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/credentials.ts) and [patchrecall/server/store.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/store.ts). Add proposed server/domain and server/ports modules; retain compatibility adapters at existing imports. Give each run immutable settings and explicit repositories/artifact/secret services.

Acceptance: existing CLI/dashboard paths and fixtures behave the same through the local adapters. Contract tests reject whole-state lost updates. Avoid a simultaneous UI rewrite or directory rename.

Implementation: [port boundaries and local adapter limits](patchrecall/server/ports/README.md), with [third-batch evidence](docs/implementation/2026-11-16-third-batch.md). Clean candidate revision 4 passed 705/705 tests, typecheck, build and both browser suites. The remaining live local phase/memory bindings and some process-wide adapter inputs are explicit; this is not a hosted-ready Workflow or SQL adapter.

**2.2 — Implement job, event, evidence and approval schemas.**  
Add proposed server/protocol modules and contract-version tests. Define allowed state transitions and reason codes shared by UI and runners. Validate untrusted event payloads, bounded artifact manifests and tenant/run/attempt association. Separate policy/verification versions from wire-protocol versions.

Acceptance: duplicate/out-of-order messages, incompatible versions, stale attempts, wrong tenant and forged artifact references are rejected or safely deduplicated. Replay reproduces the same final displayed state.

Implementation: [versioned contracts and trust requirements](patchrecall/server/protocol/README.md). The pure reducer checks independently server-loaded authority and completed artifact records; HTTP/dispatch, ledger transactions, signatures and actual byte verification remain later integration. All 84 protocol tests and the clean 705/705 full suite passed.

**2.3 — Make phase and apply recovery explicit.** Covers V06.  
Refine [patchrecall/server/phase-execution.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/phase-execution.ts), existing checkpoint logic and [patchrecall/server/folder-imports.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/folder-imports.ts). Use atomic metadata replacement where needed, durable intent/results and safe resume checks. Define restart behavior for setup, editing, validation, review, apply and publication separately.

Acceptance: terminate the process at each boundary. Resume only from a valid identity; rerun invalidated checks/review. Partial folder apply displays exactly which paths changed and offers verified recovery from backups. Repeated recovery never overwrites an intervening user edit.

Implementation: [fourth-batch report](docs/implementation/2026-11-16-fourth-batch.md). Durable operation/path journals bind admission, attempt, plan and source. Recovery hashes actual tracked bytes, refuses ambiguous missing-file restoration and requires explicit exact-operation consent. All 17 execution termination cases, 16 folder cases and four source-identity cases pass in the clean 752/752 suite; desktop/mobile recovery confirmation and resume checks pass. Power-loss, hostile-filesystem and hosted lease qualification remain later work.

**2.4 — Make model capacity and scheduling explicit.** Covers V02.  
Extend [patchrecall/server/text-model.ts](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/text-model.ts), model probing, review adapters and intelligence scheduling. Record effective context/output budgets; negotiate supported local settings rather than assuming advertised context. Reserve response capacity, conservatively estimate input when tokenizer metadata is unavailable, and split/reject oversized work. Enforce per-endpoint concurrency across runner analysis/repair/review and participating CLI commands.

Acceptance: test the observed 4K-runtime/32K-advertised case, truncation, cold start, cancellation, 429 and busy endpoints. No silent source truncation or fallback to a paid/cloud route. Demonstrate bounded foreground waits; record raw model time separately from queue delay.

Implementation: [capacity/scheduling evidence](docs/implementation/2026-11-16-fourth-batch.md). Ten deterministic cases exercise effective budgets, completion refusal, cancellation/busy, cross-process/dead-owner leases, 429 retry timing and local-tool gateway limits. The actual local profile records 4096 loaded/32768 advertised tokens, 512 output reserve and 3328 conservative input allowance. Plain loopback Ollama is qualified for this smoke profile; authenticated local reverse proxies and live hosted/account providers remain unqualified.

**2.5 — Run a reproducible real-model pilot.** Covers V01, V03 initially.  
Use the existing reliability and evaluation tooling with separate disposable settings/data. Include planning/scoped editing in a dedicated production-workflow smoke series: the existing registered comparison protocols deliberately disable some of that behavior. Run basic bug, regression-test, dependency-fix, no-change, review-finding and unsupported-task cases.

Acceptance: complete at least one real successful repair end-to-end with matching candidate/check/review identities, plus truthful negative outcomes. Keep all failed attempts. Under the confirmed US$0 cap, use an available local model and existing hardware; paid API calls require a revised owner-approved budget. Record unavailable or insufficient hardware/model capacity honestly. A 30-run reliability pilot is descriptive and does not establish broad repair accuracy or a confident 95% service rate.

Completed the minimum descriptive pilot acceptance: [frozen real-model result](integration-audit/saas-2026-11-16-fourth-batch/pilot/frozen/2026-11-16T18-03-27-611Z-bug/results.json) and [pilot verification](integration-audit/saas-2026-11-16-fourth-batch/pilot-summary.json). Qwen2.5-Coder 7B/Q4_K_M on existing CPU hardware produced eligible candidate `5e296c2cab111e7d576b6049a5bab0c650d81bd6` with matching passing check and complete clean full-source review. All 111 captured execution-source hashes and 708 non-test manifest entries match the final candidate. The original model run's revision-3 ledger is retained; final revision 4 changes only six test mocks. All nine exploratory series/19 cases are retained, including refusals and wrong review outcomes. The six-case exploratory series includes three eligible changes, no-change ineligible, a bad candidate rejected by review and an oversized refusal. The dependency case is an offline manifest fixture; no live advisory/registry or broad reliability/accuracy claim is delivered. The model was stopped after its work at the owner's request, with shutdown verified.

**P2 exit:** the standalone adapter passes compatibility tests; both future runners can use the same contracts; a current model-backed success is demonstrated. Do not spend months building hosted features around an unqualified execution path.

### P3 — Build the hosted foundation
Dependencies: 2.1–2.2; use P1 safeguards. Output: authenticated staging service and durable dispatch.

**3.1 — Add identity, tenancy and transactional persistence.** Covers S01, S02, S05.  
Create a separate hosted entry point and proposed server/hosted/auth and server/persistence/postgres modules. Derive tenant context from authenticated membership; require it in every service call. Add composite ownership constraints, optimistic revisions and transactional state transitions. Configure database roles so application requests cannot bypass intended tenant protections.

Acceptance: two unrelated accounts cannot read/change/search/export each other's objects, including caches and signed artifact URLs. Concurrent writers preserve both changes. Expired/revoked membership loses access; every route, including diagnostics/admin functions, has an explicit policy.

**Completed local qualification on 17 November 2026 (IST):** [fifth-batch report](docs/implementation/2026-11-17-fifth-batch.md) and [checksum evidence](integration-audit/saas-2026-11-17-fifth-batch/verification-summary.json). Normalized entity tables, composite ownership constraints, forced RLS, restricted-role startup checks, transaction-local authenticated membership, expiry/revocation locks, per-entity CAS and transactional audit writes passed actual native PostgreSQL 18.6 tests. Every exposed HTTP route denies missing identity/unrelated membership; search/export are scoped and uncached. Artifact metadata/download requests authorize ownership, then byte delivery stays disabled pending 3.3. No signed URLs are issued. **777 compatibility tests** passed at revision 1; all 813 unaffected files match final revision 3, which passed **28 SQL/HTTP tests, one startup regression, typecheck and build** (806 total). A missing `NODE_ENV` in the new regression caused retained revision-2 typecheck/build failures and was corrected. The plain-HTTP entry is loopback-only; live managed identity, TLS/production deployment and actual scoped signed byte operations remain future qualification gates. No services were provisioned, no spending occurred, and Ollama remained off. The standalone local entry point/history is preserved.

**3.2 — Add durable scheduling, leases and event delivery.** Covers S06.  
Implement persisted job admission, transactional outbox/enqueue, fencing, per-tenant queue limits, fairness and cancellation. Reserve capacity before assignment. Start with proposed 15-second heartbeats and 90-second leases, tuned by failure tests; do not blindly restart an edit after lease loss. Separate queue state from workflow state.

Acceptance: duplicate delivery and API/worker restarts produce one logical attempt; expired workers cannot finalize it. Reconciliation handles uncertain effects. Queued work survives deploys; quotas prevent one tenant starving the others.

**Completed local qualification on 17 November 2026 (IST):** [sixth-batch report](docs/implementation/2026-11-17-sixth-batch.md) and [checksum evidence](integration-audit/saas-2026-11-17-sixth-batch/verification-summary.json). Immutable operator templates, scoped idempotent admission, atomic outbox/quota/reservation, 15-second heartbeats/90-second fenced leases, paged compatible-tenant fairness and current registration/identity guards passed **83 actual PostgreSQL/HTTP tests**. Cancellation/lease loss retain capacity until confirmed stop; safe explicit retry survives sweep-before-claim without resetting the immutable contract. Actual process termination/restart and failed cleanup are covered. **121 affected protocol/auth/SDK tests** passed; **668 unchanged tests** retain their original compatible evidence (872 total across recorded revisions). Frozen revision 1, typecheck and production build passed. The first build advisory stop and audit-tool correction remain recorded. A moderate Next.js 16.4.2 production advisory was independently verified; patch 16.4.6 is queued for next-package validation. No model/service spend, customer runner exposure or signed artifact qualification is implied; Ollama stayed off.

**3.3 — Add scoped secrets and artifacts.** Covers S08.  
Move cloud credentials behind SecretResolver; encrypt and version them with revocation. Issue narrow, short-lived upload/download grants bound to tenant/run/attempt, size and checksum. Model endpoint access uses allowlisted routes/controlled egress; deny internal metadata/private network targets and unsafe redirects.

Acceptance: wrong-tenant/stale uploads fail; incomplete artifacts never satisfy verification. Canary secrets do not reach logs, exports or other tool environments. Secret revocation blocks new calls. Local-only paths never cause a hosted API request to the customer's supposed localhost.

**Completed local injected-provider qualification on 17 November 2026 (IST):** [seventh-batch report](docs/implementation/2026-11-17-seventh-batch.md) and [checksum evidence](integration-audit/saas-2026-11-17-seventh-batch/verification-summary.json). AES-256-GCM scope/version/purpose authentication, separate restricted service roles, current authority/revocation, exact artifact transfer/project/run/attempt/fence confirmations, one-use account grants and verified partial/final orphan cleanup passed **118 actual PostgreSQL/HTTP tests**. **214 protocol/auth/storage/egress tests** passed, including 83 synthetic SSRF/pinned-transport cases; 668 unchanged tests retain historical compatible evidence (1,000 total across recorded revisions). Actual producer kills during body/publication and commit-time expiry are covered. Next.js 16.4.6 fixes the retained advisory; frozen production audit is clear, typecheck/build and all three browser suites passed at 1280/390 px. No model call or paid service was used. Default providers remain disabled; metadata-only privacy and no secret/input/cloud admission are preserved. Managed KMS/object-provider signed URLs, deployed TLS, device transport and production restore remain unqualified.

**3.4 — Add GitHub App grants and a trusted publisher.** Covers S07 and hosted D03/D04 closure.  
Implement installation/repository authorization, permission refresh, webhook signature verification/deduplication and PR reconciliation. Resolve fork/author permissions from 0.2. Execute publishing through a trusted service that accepts only an approved immutable candidate and cannot run repository scripts. Local publication may use the explicitly chosen customer-local identity.

Acceptance: private repository, third-party fork, revoked grant, protected branch, stale head, closed/reopened PR and ambiguous push/create response are covered. Both runner modes deliver approved drafts without using a shared server `gh` account.

**Completed local injected-provider qualification on 17 November 2026 (IST):** [eighth-batch report](docs/implementation/2026-11-17-eighth-batch.md) and [checksum evidence](integration-audit/saas-2026-11-17-eighth-batch/verification-summary.json). Scoped installation/repository bindings, authoritative permission/branch refresh, raw-byte signed webhook deduplication, immutable removal tombstones, independent confirmed P2 evidence and authenticated exact approvals passed **135 actual PostgreSQL/HTTP tests**. **235 protocol/auth/storage/SDK/egress/publication tests** passed, including native exact-object/old-SHA CAS, ref-junction and source/receive-pack hook canaries. A combined native SQL/confirmed-byte/bare-Git/fixture-PR journey produced one intended draft. **370 tests ran fresh; 668 unchanged tests retain historical source-compatible evidence** (1,038 total across recorded revisions). Frozen revision 1, clean offline installs, typecheck/build, zero production audit findings and all three 1280/390 px browser suites passed. Migrations 001–004, source/export/protected files and HEAD/index were preserved. Default providers, live GitHub/forks, cloud/customer transports and paid admission remain disabled; branch-only expired approvals still need a qualified operator supersession workflow. No real model/GitHub call or spending occurred. Ollama, owned PostgreSQL, fixture listeners and owned Playwright processes are off. This closes the local foundation, not the live S07/D03/D04 or both-runner delivery gates.

**3.5 — Add metering and budget enforcement before cloud work.** Covers S09.  
Record provider calls, token usage when available, compute/storage consumption, reservation/settlement and retry cost. Treat unavailable usage as unknown/reconciled, not zero. Make run admission and budget reservation atomic. Add per-tenant and global spending caps and an emergency stop for new paid work.

Acceptance: concurrent starts cannot overspend reservations; cancellation releases unused budget; duplicate events do not double-charge. Lost provider responses have a defined reconciliation policy. Account CLI subscription usage is neither pooled nor represented as exact API-token billing.

**3.6 — Deploy the staging foundation with operational visibility.** Starts S10, S11, S12.  
Add infrastructure/configuration for API/workers/PostgreSQL/object storage, TLS, health endpoints and redacted traces. Compile production Node entry points; verify a production-dependency install runs without depending on development-only `tsx`. Add migration checks, deployment identities and initial backups.

Acceptance: fresh deployment, two-account access tests, controlled worker loss and a staging restore pass. Alerts fire for failed persistence, stalled jobs and failed backups. No public customer-code workload is admitted yet.

**P3 exit:** tenant boundaries, storage concurrency and job recovery pass before either networked runner is exposed to customers.

### P4 — Deliver the customer-local runner
Dependencies: P3 dispatch/identity; P2 local execution. Output: usable local-runner alpha.

**4.1 — Pair, authenticate and reconnect devices.** Covers S03.  
Add a proposed cli/runner entry point with register/start/status/revoke behavior. Use an expiring one-use pairing flow, bound to an authenticated workspace, with the customer confirming workspace identity locally. Store device credentials in the OS vault. Pull leases over outbound TLS and reconnect with cursor/sequence recovery.

Acceptance: pairing reuse, wrong workspace, revoked device, sleep/resume, proxy/network loss and incompatible protocol versions fail safely. Do not open an inbound public listener.

**4.2 — Enforce local permissions and data-sharing policy.** Covers S03, S08, S13.  
Register local repositories as aliases after local selection. Enforce allowed roots/commands, execution/model policy, resource/deadline limits and publication/apply consent on the runner. Keep source and full logs local unless the configured sharing policy allows upload; audit receipts redact sensitive fields. Pause new hosted work on expired leases.

Acceptance: a malformed or unauthorized job cannot choose arbitrary system paths or commands. Disconnect/replay cannot bypass consent. Metadata-only mode keeps task/source/diff/log content off hosted storage. Label uploaded evidence as customer-runner-reported.

**4.3 — Package, update and diagnose the runner.** Covers S14.  
Build signed or integrity-verified distributions for Windows and Linux first; qualify macOS separately. Pin supported Node/engine versions, detect Git/Ollama/Docker and add a safe update/rollback path. Keep interrupted jobs/receipts across upgrades. Installation and device registration are separate.

Acceptance: fresh machine install, upgrade during an idle/active job, rollback, corrupt download and expired credentials are exercised. Uninstallation handles credentials and retained customer data explicitly.

**4.4 — Qualify the local customer journey.** Covers S15, V01, V04, V06.  
Run hosted signup → pair device → select repository/model → repair → evidence → explicit apply/draft PR → feedback update. Include a non-Git conflict/partial-apply recovery path and model unavailable/busy cases.

Acceptance: the journey works on the supported OS matrix with real Ollama/API-backed runs, and the hosted UI accurately distinguishes device offline, model busy, failed task and awaiting approval.

### P5 — Deliver the isolated cloud runner
Dependencies: P3, P2 protocol; can develop independently of P4 once those contracts are stable. Output: cloud-runner alpha.

**5.1 — Qualify the sandbox boundary.** Covers S04.  
Implement SandboxProvider for the chosen managed microVM service. Verify host separation, disabled privilege escalation, per-job filesystem/network limits, cancellation and credential handling. Keep the API, queue credentials and publication credentials outside the untrusted guest. Supply model access through a job-scoped gateway/token with budget/route restrictions.

Acceptance: hostile source cannot access another guest/tenant, supervisor credentials, metadata services or unrestricted internal networking. Failed isolation tests block cloud launch; an ordinary Docker container is not an automatic fallback.

**5.2 — Run the full workflow inside disposable execution environments.**  
Provision digest-pinned toolchain images; fetch only authorized source; perform Git/edit/setup/check/review within the intended boundary. Use verified artifact transfer and destroy environments after completion. Separate repository-script and agent credential contexts; narrowly scoped tokens still have limits if code and credentials share a guest, so use brokered access where possible.

Acceptance: no customer code executes on the supervisor/publisher. End-to-end candidate/evidence identities match. Runtime caps stop stuck jobs, and lease loss removes credentials and terminates/reconciles the environment.

**5.3 — Add abuse controls and lifecycle cleanup.** Covers S04, S06, S13.  
Enforce concurrency, CPU/memory/disk/network/time quotas, outbound policy and cache isolation. Sweep orphaned environments, credentials, incomplete uploads and expired scratch data. Admit customers gradually behind quotas; detect repeated abusive resource use.

Acceptance: fork bombs, disk filling, oversized clone, malicious hooks/configs, unexpected egress, stale workers and supervisor crashes stay bounded. Cleanup evidence proves no environment or token remains usable after its lifecycle ends.

**5.4 — Qualify the cloud customer journey.** Covers S15, V01, V04.  
Exercise the same product contract as 4.4 using customer-scoped GitHub grants and one qualified API model, including external-fork draft PRs. Verify absence of dependencies on the developer laptop's filesystem, credentials, Ollama or installed CLIs.

Acceptance: fresh staging tenants complete repairs/publication/follow-up; errors remain accurate for provider downtime, missing access, rejected policy, budget exhaustion and unsupported repositories.

### P6 — Complete the customer product and operations
Dependencies: P3; integrate P4/P5 as they become available. Output: a limited paid-beta candidate.

**6.1 — Build the hosted customer flows with the existing design language.** Covers S15, D08/D09 integration.  
Before coding, document screen states and interaction mocks. Keep IBM Plex Sans/Mono, charcoal/neutral surfaces and restrained green verification accents. The main interaction is choosing an execution location with a clear source/model destination, followed by progressive evidence and an explicit approval preview. Keep motion subtle and support reduced motion.

Implement sign-in/workspace, repositories, devices, run creation/history/details, approval, connections, usage/billing and data controls. Shared domain reason codes drive recovery actions; no user-facing stack traces or internal worker jargon.

Acceptance: keyboard/accessibility and mobile/desktop checks cover both modes, empty/loading/error/offline/partial states, project switching and revoked access. No stale success state survives a newer failure.

**6.2 — Connect billing and entitlements.** Completes S09.  
Integrate the selected billing provider with server-verified webhook events and the internal usage ledger. Define plan access, cancellation, invoices/receipts, refunds/credits and behavior when payment fails. Show reserved/used budget before a run; distinguish platform costs from customer BYOK costs.

Acceptance: replay/out-of-order payment events cannot double-credit, double-charge or silently restore cancelled access. Paid job admission requires current entitlement and budget. Test in the provider's sandbox before accepting money.

**6.3 — Implement retention, export, deletion and full restore.** Covers S12, S13.  
Define per-data-class lifetimes before inviting customers. Suggested beta defaults: scratch source removed within 24 hours of terminal jobs; sensitive logs retained 7 days; customer-visible evidence 30 days; backups expire within a documented maximum such as 35 days. These are proposed defaults to reconcile with customer contracts and recovery needs. Never retroactively delete existing local history.

Implement tenant export/delete across DB, objects, indexes, model/graph integrations and training quarantine. Keep deletion tombstones so a restore cannot resurrect deleted customer data. Use application-consistent backup manifests for metadata and artifacts; monitor failures.

Acceptance: restore into a clean environment, verify relationships/hashes and enforce pending deletions. Prove export authorization and lifecycle cleanup. Later proposed production objectives are hosted metadata RPO ≤15 minutes and service RTO ≤4 hours, requiring a revised budget and successful restore drills. ADR 0005's deferred hosted beta scenario uses RPO ≤24 hours/RTO ≤8 hours; neither hosted target is delivered or promised under the current US$0 local-first plan.

**6.4 — Finish releases, monitoring and support procedures.** Completes S10, S11, S14.  
Use backward-compatible migrations, staged API/runner protocol support, canary deploys and rollback. Add alerts/dashboards for availability, queue delay, provider latency, stuck jobs, budget drift, backup/deletion failure and publication reconciliation. Prepare redacted support bundles, incident/restore procedures and accurate privacy/terms/provider disclosures.

Acceptance: exercise a failed deploy, database migration rollback strategy, an old runner connecting to a new API and a provider outage. Backups and deletion jobs remain operational. Customer support can find a run's failure without unrestricted source/secret access.

### P7 — Qualify and release the supported service
Dependencies: all required packages above. Output: evidence-based release decision.

**7.1 — Run the complete deterministic acceptance matrix.** Covers V04, V06.  
Add hosted DB/queue integration tests and browser suites alongside the existing tests. Update test discovery so new subdirectory suites actually run; retain the current Windows/Ubuntu checks. Scan shipped Node, Python, CLI and image dependencies.

Acceptance: every D regression plus tenant, lease, replay, scope, quota, restart, apply and publication scenario passes on the exact candidate release. No unresolved critical/high security or data-loss defect in the supported workflows.

**7.2 — Perform security review and load/recovery qualification.**  
Have an independent reviewer examine tenancy, runner dispatch, sandboxing, secrets and publication. Run at the documented beta capacity; proposed starting capacity is ten concurrent cloud jobs across ten tenants, with a separate one-model-call-at-a-time local profile. Include a 24-hour mixed-workload soak and forced infrastructure failures.

Acceptance: no cross-tenant access, duplicate outward action, unbounded resource use or unrecoverable job corruption. Proposed metadata-API target: p95 <500 ms at beta capacity, excluding artifact transfer and model execution. Queue waits and cold starts have their own measured limits. Tune capacity before changing advertised targets.

**7.3 — Complete the reliability and quality qualification series.** Covers V01–V05.  
Freeze source, model/settings, hardware/runtime, protocol and dataset hashes before qualification. Use the existing reliability series for infrastructure outcomes, the registered fixture comparison for hidden-test repair/verification quality, and a separate current-production-workflow suite for planning and both runner modes. Run the registered SWE-bench series before making its broader real-repository performance claim. Keep its specified 100-instance selection/protocol intact.

Acceptance: for each supported runner/model profile, collect at least 100 terminal qualification jobs spanning the supported workflow cases and require observed infrastructure completion ≥95%, with a reported 95% interval and all planned jobs accounted for. Publish a “confidently meets 95%” claim only if its lower interval bound reaches 95%. Repeated runs of one tiny fixture do not establish broad task reliability.

Pre-register quality acceptance before the held-out series. A conservative starting gate is zero false Verified calls on the deliberately bad-patch regression corpus, plus transparent hidden-test results, precision/recall and false-positive intervals for the evaluation tasks. If the wider study does not support a strong Verified claim, narrow the label/promise to recorded checks and review or withhold that release claim. Never tune the threshold after seeing the qualification results. V05 closes by retaining optional learning features as experimental unless their separate study succeeds.

**7.4 — Release by gates and preserve rollback.**  
Internal standalone qualification → authenticated staff staging → invite-only dual-runner alpha → limited paid beta → wider production. Keep both execution choices in the final supported product; do not call a local-only milestone the complete delivery.

Acceptance: the release checklist names the exact version, support matrix, known limits, evidence links, cost ceiling, owner/on-call contact and rollback procedure. No customer data, real PR or paid infrastructure is changed as part of this planning task.

## 5. Dependency map and effort

Critical path: **P0 → P1 → P2 → P3 → P4 and P5 → P6 → P7**. Operational foundations start in P3, not at the end. P4/P5 can be implemented independently once dispatch/evidence contracts stabilize; P6 UI work can overlap with their integration. This is a work-dependency plan, not a request to start agents or create external tasks.

| Milestone | Rough focused engineer effort | Exit artifact |
| --- | --- | --- |
| P0 | 1–2 days | Reproducible baseline and decision records |
| P1 | 1–2 weeks | Defect regression suite and stable local release |
| P2 | 2–3 weeks | Shared ports/contracts and real-model pilot |
| P3 | 3–5 weeks | Tenant-safe staging API, storage and dispatch |
| P4 | 2–4 weeks | Packaged paired local runner |
| P5 | 3–5 weeks | Qualified isolated cloud runner |
| P6 | 2–4 weeks | Customer flows, billing and operations |
| P7 | 2–4 weeks | Qualification dossier and release decision |

Treat **roughly 16–28 focused engineer-weeks** as an initial planning range for the full scope, not a delivery promise. It assumes an experienced full-time implementer using managed services and the deliberately limited initial support matrix. External reviews, provider setup and unresolved core-model performance can extend elapsed time. Re-estimate after P1 and the P3/P5 provider spikes. If budget is tight, reduce beta capacity and engine/toolchain breadth while retaining both runner modes and safety gates.

## 6. Complete audit-to-work mapping

A gap is closed only when the referenced acceptance evidence exists. Merely merging a package does not close its validation gap.

| Audit gap | Primary work packages |
| --- | --- |
| D01 Publication gate | 1.1, 1.3, 2.2, 3.4 |
| D02 AI policy | 1.2 |
| D03 Partial publication | 1.3, 3.4 |
| D04 Remote PR head | 1.3, 3.4 |
| D05 Scan freshness | 1.4 |
| D06 Security-fix proof | 1.4, 5.2 |
| D07 Test integrity | 1.1, 7.3 |
| D08 Project drafts | 1.5, 6.1 |
| D09 Navigation/test | 1.5, 7.1 |
| D10 State recovery | 1.6, 2.3 |
| S01 Authentication | 3.1, 6.1 |
| S02 Tenant isolation | 3.1–3.3, 7.2 |
| S03 Local runner protocol | 2.2, 4.1, 4.2 |
| S04 Cloud isolation | 5.1–5.3, 7.2 |
| S05 Shared persistence | 2.1, 3.1 |
| S06 Jobs/recovery | 2.3, 3.2, 5.3 |
| S07 GitHub integration | 0.2, 3.4 |
| S08 Secrets | 3.3, 4.2, 5.2 |
| S09 Usage/billing | 3.5, 6.2 |
| S10 Deployment | 3.6, 6.4 |
| S11 Operations | 3.6, 6.4, 7.2 |
| S12 Backups/restore | 3.6, 6.3 |
| S13 Data lifecycle | 4.2, 5.3, 6.3 |
| S14 Runner distribution | 4.3, 6.4 |
| S15 Onboarding | 4.4, 5.4, 6.1 |
| V01 Real-model chain | 2.5, 4.4, 5.4, 7.3 |
| V02 Model capacity | 2.4, 7.3 |
| V03 Quality measurements | 2.5, 7.3 |
| V04 Release validation | 7.1–7.4 |
| V05 Experimental benefits | 0.2, 7.3; defer promotional claims |
| V06 Interruptions/apply | 2.3, 4.4, 7.1 |

Scope limits are carried by 0.2's support contract and 6.1's preflight/error UI. Unsupported scanners, oversized review input and truncated PR feedback must remain visible limitations. No need to implement every ecosystem before launch.

## 7. Migration, rollout and implementation discipline

- Preserve [the standalone local entry point](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/index.ts) and existing CLI commands. Add hosted entry points rather than changing the current local trust assumptions underneath users.
- Import local history into hosted storage only through an explicit preview showing tenant assignment, content shared and exclusions. Existing credentials, local paths, graph data and learning samples are not automatically uploaded.
- Recompute eligibility from available evidence when migrating historical runs. Missing provenance becomes unknown/diagnostic; migration must not manufacture a verification result.
- Use additive schema changes and versioned protocols. Back up first, test migration on copied data, then switch readers/writers. Avoid indefinite dual writes; any temporary dual-write phase requires reconciliation and a retirement date.
- Reuse the existing adapters, journal, scoped editing, review guards and evaluation harnesses. Replace global state/env dependencies at their boundaries in small steps.
- Separate deterministic tests from live models and GitHub integration. Keep fixture engines visibly marked. Use test repositories and billing sandboxes for external-effect tests.
- Each work package records: linked audit IDs, changed modules, acceptance evidence, data migration impact, rollback and remaining limitations. Do not rewrite unrelated UI/source while closing a bug.
- Decisions involving service purchases, public deployment, real repository publication or destructive data migration are implemented and reviewed concretely before execution under the user's applicable authorization. Package status and evidence distinguish completed implementation from the remaining planned work.

## 8. Implementation batches

Completed **0.1, then 1.1, 1.2 and 1.5** on 16 November 2026. These establish the preserved baseline, enforce candidate evidence and contribution-policy checks, and fix misleading navigation/project state before introducing new infrastructure. The [batch report](docs/implementation/2026-11-16-first-batch.md) records the passing deterministic checks and remaining limitations.

Completed the second batch, **1.3, 1.4 and 1.6**, on 16 November 2026. The [second-batch report](docs/implementation/2026-11-16-second-batch.md) records exact-commit publication/recovery, source-bound dependency checks, schema-3 state recovery and the passing P1 exit.

Completed the third batch, **2.1 execution/storage ports and 2.2 job/event/evidence/approval contracts**, alongside **0.2 architecture/commercial decision records** revised for the confirmed US$0 operating cap. Clean candidate revision 4 passed **705/705 tests with none skipped**, typecheck, production build and both browser suites at 1280/390 px. See the [third-batch report](docs/implementation/2026-11-16-third-batch.md), [source verification](integration-audit/saas-2026-11-16-third-batch/source-verification.json), [full test log](integration-audit/saas-2026-11-16-third-batch/candidate-tests-final.log) and [checksum summary](integration-audit/saas-2026-11-16-third-batch/verification-summary.json). P2 and 0.2 remain in progress; no live-provider/hosted qualification is implied.

Completed the fourth batch, **2.3 phase/apply recovery, 2.4 model capacity/scheduling and 2.5 a current real-model pilot**, on 17 November 2026 (IST), using existing local resources. Final candidate revision 4 passed **752/752 tests with none skipped**, typecheck, production build and all three browser suites at 1280/390 px. The [fourth-batch report](docs/implementation/2026-11-16-fourth-batch.md), [actual check records](integration-audit/saas-2026-11-16-fourth-batch/check-results.json), [source verification](integration-audit/saas-2026-11-16-fourth-batch/source-verification.json), [full test log](integration-audit/saas-2026-11-16-fourth-batch/candidate-tests-final.log) and [checksum summary](integration-audit/saas-2026-11-16-fourth-batch/verification-summary.json) retain the evidence. The source-bound real-model success satisfies the standalone-local P2 exit. Model, review and wider service quality claims remain constrained to the recorded smoke scope; the model is off.

Remaining 0.2 customer/business-country inputs are still open. Hosted vendor/fork/sandbox adoption is deferred until funded and qualified. Investigate the retained local planning/reviewer failures before making broader quality claims or beginning funded hosted adoption.

Completed the fifth batch, **3.1 authenticated workspace access and PostgreSQL persistence**, then the sixth batch, **3.2 durable scheduling, leases and event delivery**, on 17 November 2026 (IST). The [fifth-batch report](docs/implementation/2026-11-17-fifth-batch.md) preserves 806 passing tests across recorded revisions. The [sixth-batch report](docs/implementation/2026-11-17-sixth-batch.md) records **204 fresh tests and 668 source-compatible historical tests**, final typecheck/build, exact source preservation and the newly verified moderate Next.js advisory. The model stayed off and no paid services were provisioned. Continue with **3.3 scoped secrets and confirmed artifact storage**; patch the reported Next.js dependency before release. P3 and production gates remain open.

Completed the seventh batch, **3.3 scoped secrets, confirmed artifact storage and fixed model egress**, on 17 November 2026 (IST). The [seventh-batch report](docs/implementation/2026-11-17-seventh-batch.md) records **332 fresh tests and 668 compatible historical tests**, exact source/migration preservation, current authority and producer recovery, plus Next.js 16.4.6 with a clear production audit and passing production/browser checks. All tests use existing local resources, ephemeral wrapping keys and private fixture bytes; managed providers, paid work and networked customer runners remain disabled. Next: **3.4 GitHub App grants and trusted publication**.

Completed the eighth batch, **3.4 scoped publication authority, signed webhooks and a trusted exact-candidate publisher**, on 17 November 2026 (IST). The [eighth-batch report](docs/implementation/2026-11-17-eighth-batch.md) records **370 fresh tests and 668 compatible historical tests**, one actual native Git push with one fixture draft, immutable removal/approval/intent authority, explicit protected-head refusal and exact failure reconciliation. All final source, install, typecheck, build, production audit and browser checks passed; model and owned runtime shutdown were verified. Live GitHub permissions/forks, networked runner delivery and expired branch-only supersession remain qualification gates. Next: **3.5 metering and budget enforcement**, retaining the confirmed US$0 cap. P3 remains in progress.

The ninth batch implements the **3.5 local metering foundation** and starts **3.6 production packaging and local operations**. Hosted admission remains local and zero-cost. Metered cloud execution requires qualified providers and a funded staging environment. [Implementation report](docs/implementation/2026-11-23-ninth-batch.md)

The tenth batch implements P4 device enrollment and outbound lease transport and adds a self-contained CLI bundle for local qualification. The transport can recover its lease identity and accepted event cursor over HTTPS. Repository execution, local alias consent, approved evidence delivery, public-facing deployment and update qualification remain open. [Implementation report](docs/implementation/2026-11-23-tenth-batch.md)

The eleventh batch adds locally staged, metadata-only Git repairs through the Windows runner bundle. The staged task, candidate checkout and evidence remain on the device. The hosted queue records a salted task reference and lifecycle receipts. [Implementation report](docs/implementation/2026-11-23-eleventh-batch.md)

The twelfth batch adds explicit local Git apply and qualifies it in the same Windows journey. The exact candidate goes onto a new local branch. A concurrent replay, a stale base, a conflicting branch and pre-existing working changes were exercised. [Implementation report](docs/implementation/2026-11-23-twelfth-batch.md)

The thirteenth batch adds a checksum-verified release launcher and qualifies install, active and idle updates, rollback and data-preserving uninstall on Windows. The launcher also passed an Ubuntu WSL smoke test with verified Node 24 release bytes. [Implementation report](docs/implementation/2026-11-23-thirteenth-batch.md)

The fourteenth batch adds a pre-enrollment runner diagnosis command. Windows verified the actual Git binary, Node profile and installed Ollama tag. The hosted runner fixture exercised missing models, changed digests, and a temporarily unavailable loopback service. [Implementation report](docs/implementation/2026-11-23-fourteenth-batch.md)

The fifteenth batch qualifies a live Ollama repair through the installed Windows runner. The same candidate passed checks, completed review and was applied to a new local branch after explicit approval. The live smoke test used native Ollama and Qwen2.5-Coder 1.5B at ₹0. [Implementation report](docs/implementation/2026-11-27-fifteenth-batch.md)

The sixteenth batch connects the installed runner's non-Git folder path to private snapshots, hosted lease execution, exact-candidate apply and the existing folder recovery journal. A Windows fixture exercised an edit after staging, process termination after one file changed and selective recovery in the presence of a newer edit. [Implementation report](docs/implementation/2026-11-27-sixteenth-batch.md)

The seventeenth batch adds authenticated device presence and runner-reported terminal outcomes to the hosted API. The Windows journey exercised actual scheduler contention, an unavailable loopback service, a candidate awaiting local approval and fallback to the legacy receipt format. [Implementation report](docs/implementation/2026-11-27-seventeenth-batch.md)

The eighteenth batch enables an opt-in upload path for paired runners with live approved-source leases. The local HTTPS fixture verifies exact bytes, loss and reissue of grants, device isolation, and revocation before confirmation. [Implementation report](docs/implementation/2026-11-27-eighteenth-batch.md)

The nineteenth batch joins approved-source runner manifests and evidence to owner preview, approval and the trusted publisher. Native PostgreSQL, verified loopback TLS and real local Git confirmed one draft under a simulated GitHub provider for the approved commit and tree. [Implementation report](docs/implementation/2026-11-27-nineteenth-batch.md)

The twentieth batch exports evidence from an actual installed-runner repair. A forced interruption resumed transfer without rerunning the repair. The local publisher accepted the exact candidate in a draft PR fixture, and a separate live Ollama smoke shared and applied one actual reviewed SHA. [Implementation report](docs/implementation/2026-11-27-twentieth-batch.md)

The twenty-first batch replaces the manual candidate import in the local draft PR journey. The publisher rebuilds the checked commit from confirmed runner evidence and the already registered base, then verifies its exact tree and SHA before pushing. [Implementation report](docs/implementation/2026-11-27-twenty-first-batch.md)

The twenty-second batch fetches scoped review feedback for the confirmed draft head. The paired runner can stage selected current comments from that exact Git checkout, and the native PostgreSQL fixture exercised an explicit follow-up approval and update of the same simulated draft. [Implementation report](docs/implementation/2026-11-27-twenty-second-batch.md)

The twenty-third batch qualifies the installed runner on Ubuntu WSL with Linux Secret Service and native PostgreSQL. It exercises active-job update and partial folder recovery, plus live Git and non-Git repairs with checks, review and approved apply bound to one candidate SHA. The compiled hosted service also passed confirmed artifact downloads over local TLS on Windows and Ubuntu WSL, and the Linux container passed local migration, maintenance and readiness checks. [Implementation report](docs/implementation/2026-11-27-twenty-third-batch.md)

The twenty-fourth batch adds the authenticated workspace directory and the first hosted console views. Chromium exercised workspace and project switching, role-aware device pairing, runner outcomes and revocation against native PostgreSQL and an introspection fixture. [Implementation report](docs/implementation/2026-11-27-twenty-fourth-batch.md)

The twenty-fifth batch joins browser pairing to the installed Windows runner, native Credential Manager and a live private Ollama repair. The console showed the queued run and the runner's local-approval status. The installed runner applied the checked SHA after explicit local approval. The journey also exposed and fixed Git for Windows path limits during worktree creation and candidate bundling. [Implementation report](docs/implementation/2026-11-27-twenty-fifth-batch.md)

The twenty-sixth batch adds publication previews and explicit approval to the hosted console. The local browser fixture exercised a stale preview, then approved a draft and a feedback-based update through native PostgreSQL and the trusted publisher. [Implementation report](docs/implementation/2026-11-27-twenty-sixth-batch.md)

The twenty-seventh batch adds browser queueing for repairs staged privately on an enrolled device. A stale configuration review refused admission, and a fresh review queued a live Windows repair with native PostgreSQL and loopback Ollama. [Implementation report](docs/implementation/2026-11-28-twenty-seventh-batch.md)

The twenty-eighth batch exposes workspace usage and budget from the durable ledger and includes the local run's platform charge in the admission review. [Implementation report](docs/implementation/2026-11-28-twenty-eighth-batch.md)

The twenty-ninth batch adds a workspace metadata download, reads all exported collections from one PostgreSQL snapshot, and documents the hosted lifecycle and pending restore requirements. [Implementation report](docs/implementation/2026-11-28-twenty-ninth-batch.md)

The thirtieth batch adds an owner-only workspace ZIP containing the metadata snapshot, verified private artifact bytes and a checksum manifest. [Implementation report](docs/implementation/2026-11-28-thirtieth-batch.md)

The thirty-first batch adds owner-authorized deletion requests, immediate workspace access fencing and operator tombstone replay on an older database restore. [Implementation report](docs/implementation/2026-11-28-thirty-first-batch.md)

The thirty-second batch adds operator-run physical purge for the local hosted store. The drill interrupted file removal, retried against the bound store, and checked that neighboring workspaces were preserved. [Implementation report](docs/implementation/2026-11-28-thirty-second-batch.md)

The thirty-third batch adds automatic deletion receipt replication to an optional independent journal and a startup check that requires replay before serving a stale database. [Implementation report](docs/implementation/2026-11-28-thirty-third-batch.md)

The thirty-fourth batch adds scheduled expiration of confirmed hosted evidence and preserves the expired artifact record for download and export decisions. [Implementation report](docs/implementation/2026-11-28-thirty-fourth-batch.md)

The thirty-fifth batch adds a joint physical PostgreSQL and byte-store backup, manifest verification and isolated restore checks against the independent deletion journal. [Implementation report](docs/implementation/2026-11-28-thirty-fifth-batch.md)

The thirty-sixth batch adds 35-day expiry for explicitly registered local backup bundles, with verified removal and resume after interruption. [Implementation report](docs/implementation/2026-11-28-thirty-sixth-batch.md)

The thirty-seventh batch adds scoped redacted support downloads and verifies refusal and recovery during a local identity-provider outage. [Implementation report](docs/implementation/2026-11-28-thirty-seventh-batch.md)

The thirty-eighth batch removes package managers from the hosted runtime filesystem and verifies the exact Linux/amd64 image against native PostgreSQL and an advisory scan. [Implementation report](docs/implementation/2026-11-28-thirty-eighth-batch.md)

The thirty-ninth batch adds redacted queue and reconciliation counts, queue-delay warnings, and identity-provider timing. [Implementation report](docs/implementation/2026-11-28-thirty-ninth-batch.md)

The fortieth batch adds migration 18, a worker-only global budget snapshot, and maintenance warnings for cap breaches, unresolved charges and above-maximum receipts. The PostgreSQL usage suite passed with synthetic charges. [Implementation report](docs/implementation/2026-11-28-fortieth-batch.md)

The forty-first batch adds migration 19, a worker-only publication progress snapshot, and maintenance warnings for stalled or unreconciled draft-PR operations. [Implementation report](docs/implementation/2026-11-28-forty-first-batch.md)

The forty-second batch adds per-call route, outcome and provider latency telemetry to the hosted model client, without scope, prompt, credential or response data. [Implementation report](docs/implementation/2026-11-28-forty-second-batch.md)

The forty-third batch adds Auth0 token verification, migration 20 for verified session registration, and immediate sign-out. [Implementation report](docs/implementation/2026-11-30-forty-third-batch.md)

The forty-fourth batch adds the GitHub App publication adapter, switched off unless a caller enables live mode. [Implementation report](docs/implementation/2026-11-30-forty-fourth-batch.md)

The forty-fifth batch adds webhook alert delivery and a public exposure check for the tunnel. [Implementation report](docs/implementation/2026-11-30-forty-fifth-batch.md)

After batch 45, the full hosted set passed on Windows with Node 26.13.0: typecheck, 169 unit tests, 177 PostgreSQL integration tests with none skipped and the compiled-service test.

The forty-sixth batch serves the hosted console from the API with Auth0 PKCE sign-in. [Implementation report](docs/implementation/2026-12-01-forty-sixth-batch.md)

The forty-seventh batch adds the operator account enrollment command. [Implementation report](docs/implementation/2026-12-01-forty-seventh-batch.md)

The forty-eighth batch adds the live GitHub publisher worker and wires publication into the API. [Implementation report](docs/implementation/2026-12-01-forty-eighth-batch.md) On Windows with Node 26.13.0 the typecheck, 178/178 hosted unit tests, 183/183 PostgreSQL integration tests and the compiled-service test passed; the real-browser Auth0 sign-in test did not run because Playwright's Chromium was not installed.

After batch 42, the full hosted set passed on Windows with Node 26.13.0: typecheck, 144 unit tests, 170 PostgreSQL integration tests with none skipped and the compiled-service test. [Test log](integration-audit/saas-2026-11-28-windows/hosted-tests.log)

At the end of each milestone, update the package status and link actual evidence in this plan. The production decision is based on the P7 gates for the supported scope, not the number of files written or features listed.

