# SaaS implementation: execution ports, contracts and decisions

Date: 16 November 2026. Packages **2.1 and 2.2 are complete**, with **705/705 tests passing** on clean candidate revision 4. Package **0.2 has engineering decision records revised for the owner's confirmed US$0 operating budget**; customer/business-country inputs and deferred hosted feasibility acceptance remain open. P1 remains complete; P2 is in progress.

## Preserved starting point

The third-batch starting source matches P1's successful second-batch candidate revision 5: **769 source files compared, zero drift**. The earlier 590/590 passing tests are retained as historical P1 evidence. `integration-audit/saas-2026-11-16-third-batch/` preserves those sources, dependency locks, the original Git state, the plan and both earlier reports: 772 baseline files in total.

HEAD remains `fe2f2dc64d248d6f0a74c4155817f86cf40e351b`; the index is preserved. No branch, commit or PR was created. Unrelated UI and personal/presentation files remain in place. Validation uses disposable stores/repositories, command stand-ins and intercepted model/browser responses; no customer store migration, live model qualification, provider provisioning or real GitHub mutation was performed.

Candidate revision 4 contains **785 source files**: 22 changed, 16 added and 747 byte-identical relative to the source baseline. The plan/earlier reports were also preserved separately in the baseline; the candidate source set excludes those three mutable/documentation records. Eleven decision documents, the plan and this report are hashed separately in the final verification summary. All 51 protected source/UI/generated-declaration/earlier-report files are preserved. A production build may change only the two generated Next declaration import paths inside the candidate; the working-tree declaration stays untouched.

## Explicit execution/storage boundaries — 2.1

`server/ports/index.ts` defines RunRepository, ProjectRepository, ArtifactStore, SecretResolver, ModelClient, GitProvider, CheckExecutor, RunEventSink and a standalone persistence drain. `server/adapters/local-*` provides the local implementations; `domain/run-configuration.ts` contains pure admission sealing/digest helpers. Existing CLI/dashboard/engine entry points remain compatible.

Repositories return detached versioned records. Entity updates carry the expected revision and a permitted patch, reject stale writes, and cannot replace the entire Store. Admission configuration is sealed: settings, setup/runtime references, baseline object and check plan cannot be replaced through a live Run. Execution outcomes such as candidate/review SHA, checks, review and diagnostics remain mutable. Project revisions are now validated in persisted state; a malformed revision recovers the latest valid backup while retaining corrupt bytes.

Local Store saves can fail before primary replacement or after replacement during backup cleanup. A rejected entity operation reports `RepositoryPersistenceError`, the applied entity/revision and pending persistence metadata. Callers must read/reconcile and retry the persistence drain instead of blindly replaying a mutation. Successful drains clear pending receipts. Tests cover both failure boundaries and retention of unrelated entities.

Workflow admission, model requests, Git commands, checks, streamed events, top-level artifacts and persistence now use injected ports. An optional sixth constructor argument overrides ports. The remaining phase/memory/learning modules still use live local records: admission's local binding is explicit, and this Workflow is **not a hosted-ready engine or PostgreSQL adapter**. Legacy direct project mutations do not bump repository revisions and bypass repository CAS; remaining callers must be migrated before hosted persistence.

Runs use their captured settings/check/setup/runtime even after dashboard/repository configuration changes. Model clients resolve their own secrets; an absent scoped key cannot inherit another context's cached key. Default local resolvers read the selected Store directory's credentials afresh, with allowlisted environment fallback. Explicit secret values suppress that fallback. Aider and Greptile execution and their version/model/account/config probes receive the resolver, with provider/editor selection, local routing, telemetry and callbacks retained. Direct callers without a resolver keep the legacy local behavior.

CLI Verify/reliability and fixture/memory/SWE-bench evaluation explicitly select application credentials separately from their disposable run stores. Public evaluation options propagate injected resolvers to both change and Verify stages. Hosted Verify credential preflight uses the same selected resolver as execution; a valid explicit key works without unrelated saved credentials, and an empty explicit scope cannot inherit saved/global keys. Local command stand-ins exercise public APIs and every Aider readiness/edit invocation without making provider calls.

The event bridge captures compatibility events before asynchronous tail eviction, preserving every streamed log line and a 120-event snapshot tail. A 300-event burst test includes identical timestamps/messages and exact-reference retries. Ordinary repeated messages remain distinct events. Network deduplication/fencing is handled separately by the protocol. Scoped secrets are isolated at resolution/injection; arbitrary scope-only credential values echoed by a child are not covered by the current global redaction path. Scoped log-redaction canary qualification remains later secrets work.

Artifact read/write checks relative paths and existing symlink/junction containment. Synchronous paths remain local compatibility facilities for phase/binary evidence helpers; they do not provide object-store authorization or isolation from an adversarial concurrent filesystem swap. Account CLI sessions, optional graph credentials, direct Gemini/Google readiness helpers, standalone reviewer generators and process-wide local reviewer endpoint/config paths still have standalone assumptions. These boundaries are documented in `server/ports/README.md` and must be extracted/qualified before hosted use.

## Versioned job/event/evidence/approval contracts — 2.2

`server/protocol/` adds strict bounded schemas and a pure reducer/replay implementation. Wire, policy, verification, settings and check-plan versions are independent. The immutable envelope binds tenant/workspace/project/run/attempt, assigned runner, source snapshot, opaque repository aliases/grants, secret/tool/model references, paths, command plans, model/runtime limits, deadline and budget reservation. It carries no raw local paths, credential values, endpoint/environment maps or repository URLs.

Verify jobs pin the intended candidate SHA/tree/base separately from the comparison snapshot. Evidence and subsequent publication approval must match that server-issued target, including when an alternative candidate's internally consistent checks/review/artifacts would otherwise look eligible. Change/security-change jobs cannot manufacture a verified change with the baseline SHA/tree.

Trusted authority/acceptance/approval contexts are independently loaded server records, not parsed runner payloads. Events require the current scope/attempt/runner/lease/fencing token, contiguous sequence and unused deduplication ID. Exact current-token duplicates return unchanged state; conflicting duplicates, reordering, stale attempts/tokens and wrong scopes are rejected. Replay uses original acceptance timestamps/context and reconstructs the same state without external effects.

Artifact references match independently completed objects by full scope, ID, private key, SHA-256, bytes, role, media type and upload fence. Input/output counts and byte budgets are separate; accepted output sizes accumulate across manifests. Evidence uses only declared, independently confirmed artifacts. Checks match the entire configured command plan and exact SHA/tree; review/integrity/model/runtime/policy identity and coverage are bound too. Frozen security proof includes the finding, advisory snapshot, baseline/candidate lock hashes, baseline presence and candidate resolution.

Lifecycle completion does not manufacture verification: completion without submitted evidence preserves a pending verdict. Missing/error check evidence blocks, while skipped/incomplete review needs attention. A no-change event is **no proposal**, not proof that the task was satisfied. Local evidence is labelled customer-runner-reported; cloud evidence is platform-executed. These labels do not prove an owner could not alter local tests.

Approval binds the authenticated user, exact title/body/action, current target, eligible candidate/evidence/check-plan/policy digests and expiry. Local apply targets bind opaque alias/snapshot/source fingerprint/base; remote PR targets bind grants/base/expected head. An eligible changed Verify candidate may be consumed by a separately approved publication without granting edit permission to Verify. Ask/no-proposal cannot publish.

The module is **not wired into HTTP or dispatch**. Ledger CAS/transactions, authenticated context construction, enrollment, receipt signatures, actual byte hashing, grant resolution, sharing consent, token/cost accounting, sandbox execution, uploads and publication remain later services. The reducer cannot itself make storage writes atomic. `server/protocol/README.md` states these integration requirements.

## Engineering/commercial records — 0.2

[docs/decisions/README.md](../decisions/README.md) links six ADRs, a versioned register, cost scenario/worksheet and official source catalog. Each record names an owner, chosen engineering default, failure alternative and adoption gates. The owner confirmed **US$0 available for operations** during finalization. The earlier US$100 scenario is superseded; ten invited users and India-first users remain unconfirmed planning assumptions. The customer's business country is still unknown.

The active approach is standalone local execution on existing hardware/storage using an available local model, with Node/npm first, isolated candidate workspaces and explicit local/source-sharing privacy. Existing hardware, electricity, internet and usable model capacity are prerequisites; US$0 means no new recurring service spend. Supabase/pg-boss/service hosting/key management, managed E2B microVMs, hosted GitHub authorization, regional recovery targets and hosted BYOK/platform-paid business models are deferred designs behind funding and feasibility gates. No accounts, purchases, paid launch or production spend were authorized or performed.

Official-document research records concrete limits: object bytes need independent backup/checksum verification; database backups do not restore stored files; some telemetry can leave the selected data region; paid sandbox tiers and point-in-time recovery exceed the current zero budget. GitHub external-fork permissions need App user-token/grant intersection and repository-creation checks. Both sandbox and fork spikes are specified and time-boxed, **not run**. Free tiers or trial credits have not been qualified as a sustainable hosted execution service.

The worksheet retains deferred hosted comparison envelopes of **US$85.53 BYOK** and **US$103.53 platform-paid**, including labelled allowances and excluding taxes/unquoted extras. Both are unaffordable under the current cap; they are scenarios, not quotes or approved spending. The local plan allocates **US$0 incremental recurring service spend** and does not claim existing-machine operation has no resource cost. Documentation validation results are retained under `research/` in the audit directory; official references and access details live in [docs/decisions/sources.md](../decisions/sources.md).

Package 0.2 remains in progress until the remaining commercial inputs and any resumed hosted feasibility/adoption evidence are accepted. Vendor-independent ports/contracts and local recovery/capacity/model qualification can proceed within the zero-spend approach. Hosted production adoption requires funding and qualification.

## Validation

The final full suite passed **705/705 tests**, with zero failures, cancellations, skips or TODOs, against clean candidate revision 4. Clean root/app installs, typecheck, production build and both browser suites passed. Saved mobile publication and desktop follow-up screenshots were visually inspected.

| Check | Final result | Audit log |
| --- | --- | --- |
| Clean root/app installs | Passed | `candidate-install-root.log`, `candidate-install-app.log` |
| Typecheck | Passed | `candidate-typecheck-final.log` |
| Full suite | 705 passed; 0 failed/skipped | `candidate-tests-final.log` |
| Production build | Passed | `candidate-build-final.log` |
| First browser suite | Passed at 1280/390 px; 0 browser errors | `candidate-browser-first-final.log` |
| Second browser suite | Passed at 1280/390 px; 0 browser errors | `candidate-browser-second-final.log` |
| Git whitespace | Passed | `whitespace-final.log` |
| Source preservation | No baseline/working/candidate drift; HEAD/index and 51 protected files preserved | `source-verification.json` |
| Decision documentation | 2 JSON, 6 ADRs, 11 links and 14 comparison formulas validated | `research/decision-validation.json` |

All logs are under `integration-audit/saas-2026-11-16-third-batch/`. [Actual check exits and manifest binding](../../integration-audit/saas-2026-11-16-third-batch/check-results.json) and the [source/documentation/evidence checksum summary](../../integration-audit/saas-2026-11-16-third-batch/verification-summary.json) retain the final evidence. A successful local test/build does not qualify hosted services, a live model, GitHub access or hostile-workload isolation.

Focused checks passed **84/84 protocol tests**, **15/15 execution-port tests**, **3/3 Workflow integration/recovery tests**, **68/68 CLI/engine/readiness/reliability regressions**, and **3/3 public evaluation credential-scope tests**. Final review fixed the default local Ollama environment-key omission, disposable-store credential selection, public evaluation propagation, hosted preflight and readiness injection while preserving explicit scope suppression and allowlisted fallback.

The initial revision-2 full suite recorded **697 tests, 692 passing and five failing**. Four failures came from phase fixtures omitting live run registration; all **19/19 phase-patch tests** passed after fixture correction with assertions and admission/event guards retained. The fifth exposed the real CLI credential-directory regression. Revision 3 was interrupted before a full result when peer review identified additional preflight/probe propagation gaps. Its logs/check exits remain under `revision-3-evidence/`; the revision-2 failure log and failed intermediate fixture/typecheck runs are also retained. A typecheck started before one dependency reinstall finished and failed to locate tsc; the completed-install rerun passed. Evaluation's synthetic one-task memory fixture was replaced by the full valid sequence without weakening its existing protocol guard.

From a clean source copy, run root `rtk npm ci`, then from `patchrecall/`:

```text
rtk npm ci
rtk npm run typecheck
rtk proxy npx tsx --test --test-concurrency=4 tests/*.test.ts
rtk npm run build
rtk npm run test:browser:saas
rtk npm run test:browser:saas:second
```

The browser suites use intercepted APIs and temporary production Next servers at 1280 px and 390 px. They exercise the existing dashboard's behavior; no new UI design or live hosted journey is implied. Clean candidate/source manifests, install/typecheck/test/build/browser logs, preservation evidence and checksum summary live under `integration-audit/saas-2026-11-16-third-batch/`.

## Migration, rollback and next work

The local Store remains schema 3. Project revisions are an optional validated field; absent legacy revisions start at zero through the repository adapter. No destructive migration or hosted history import ran. Configuration descriptors/pending receipts are runtime metadata; JSON run configuration/outcomes remain readable by the local Store. Preserve backups, migration copies and publication journals.

Rollback restores only this batch's listed changed files/additions after checking later edits. Do not reset Git to HEAD, discard unrelated work or downgrade live execution evidence. Source rollback does not reverse external publication. An old state copy may lack current receipts; reconcile retained journals and PRs before further publication.

Next packages are **2.3 phase/apply recovery, 2.4 model capacity/scheduling and 2.5 the current real-model pilot**, with the remaining 0.2 owner inputs/feasibility checks. P2's exit still requires a current model-backed success and truthful negative outcomes. Hosted identity/storage/dispatch, enrolled runners, sandbox isolation and production qualification remain P3–P7 work.
