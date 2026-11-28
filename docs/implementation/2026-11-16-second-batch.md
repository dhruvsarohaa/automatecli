# SaaS implementation: second batch

Date: 16 November 2026. Packages **1.3, 1.4 and 1.6 are complete** with deterministic acceptance evidence. **P1 is complete**. P0 remains in progress because package 0.2 decisions are outstanding; P2–P7 have not started.

## Baseline and preservation

The starting source matches the first batch's successful candidate manifest revision 2: **751 files compared, zero drift**. Its 534/534 passing tests are historical first-batch evidence. This batch preserves a separate `baseline-source/`, dependency locks, SHA-256 manifest, Git status and staged/unstaged patches under `integration-audit/saas-2026-11-16-second-batch/`.

HEAD remains `fe2f2dc64d248d6f0a74c4155817f86cf40e351b`. No release branch, commit or pull request was created. Existing application edits, personal files, presentation output and unrelated UI work remain in place. Customer stores, credentials and model services were not used for validation.

Final candidate manifest revision 5 contains 769 files: 34 changed and 18 added relative to the second-batch baseline; 717 are byte-identical. The candidate export contains the complete application source and trusted checker bundle. Clean root/application dependency installs passed. Versioned manifests retain each earlier export's file hashes; `candidate-source/` contains the final export. The source verifier checks baseline copies, current source, candidate copies, HEAD, index and selected unrelated UI files. It permits only the intended scan/action layout changes and the production-generated declaration's two import-path changes. The working-tree `next-env.d.ts` remains untouched.

## Resumable publication — 1.3 / D03, D04

`server/publication-journal.ts` persists intent before effects, retains one authored commit and records prepared, branch-confirmed, PR-confirmed, complete and reconciliation-required stages. Approval binds the exact candidate, target, author identity, policy snapshot, title/body, final evidence and expiry through an operation digest. Markdown body bytes are retained through preparation and approval; normalized titles returned by preparation are shown in the UI.

`Workflow.validatePublication()` creates a separate Verify run for the authored SHA, using the original saved settings, runtime, setup and check plan. Its checks, integrity inspection and complete review must cover that SHA and the source tree. The original candidate's evidence remains intact. Editing approved text invalidates preparation; changed target/candidate/policy/account or expired approval refuses delivery or requires renewed preparation.

Delivery reads the remote head, performs a guarded normal push and reconciles the exact PR after ambiguous responses. A trusted pre-push hook checks advertised remote identity and is quoted so valid unusual branch names stay literal. Unrelated head movement is refused. No force push is used. GitHub PR lookup queries a branch name accepted by `gh pr list --head`, then checks owner, base, SHA and body rather than relying on the query alone.

The API reconstructs publication receipts from completed journals after a crash or failed Store save. Recovery is ordered and deduplicated; an older missing follow-up receipt cannot move its parent back from a newer revision. Missing or wrong-project parents produce a recoverable error while preserving the journal and stored state.

Closed PRs are refreshed and reopened PRs remain eligible. Resolved/outdated inline threads and stale review feedback are excluded from active repair requests. The follow-up preview recognizes its own approved commit after an ambiguous successful push so the UI can offer Resume update; unrelated remote changes remain blocked.

Validation uses disposable Git repositories/remotes and explicit GitHub command stand-ins. Failure injection covers preparation, journal writes, push, PR creation and local receipt saves. Production browser fixtures exercise prepare → inspect final SHA → explicitly approve → send/resume at desktop and mobile widths. The installed GitHub CLI help was inspected; no authenticated GitHub mutation was performed.

If the upstream base/policy or target changes after external effects may have started, re-preparation and delivery refuse while preserving the operation; that case can require manual reconciliation. Real network eventual-consistency behavior remains unqualified.

## Source-bound dependency evidence — 1.4 / D05, D06

Scan records include Git revision, lockfile/manifest hashes, npm version, report hash, frozen advisory ranges, capture time, last attempt and last successful evidence. Source changes are stale. Failed or malformed rescans persist an unavailable outcome and retain the last successful evidence with its provenance. Legacy scans lacking required provenance need a fresh scan before repair admission.

The finding-specific checker reproduces the selected finding at baseline against the scanned lockfile/manifest, then checks candidate versions against the **same frozen advisory ranges**. Baseline reproduction must fail with affected evidence; candidate resolution must pass with a matching snapshot and candidate file hashes. Missing, malformed, unavailable or mismatched receipts cannot qualify. A disappearance from a refreshed advisory feed is not treated as a successful repair.

`security-runtime.ts` provisions trusted checker/evidence files outside customer source. The checker bundles pinned semver 7.8.5, with source, rebuild script, declaration and license. Check commands carry a versioned runner capability; host execution waits for completion before cleanup. Docker receives a read-only capability mount and paths inside the container. Capability manifests include file sizes and SHA-256 hashes for future runner provisioning.

API admission refuses stale/unavailable scans or missing finding identities before model work. Evidence exports and candidate eligibility retain the original command/capability provenance. The UI exposes source/advisory identity, disables stale repair actions and wraps mobile scan/publication controls within the existing design.

Validation runs actual offline Windows Node subprocesses against temporary npm lockfiles, including through `executeProject`. Docker command stand-ins verify mount arguments, container paths and cleanup after success, failure and cancellation. The installed Docker client has no available daemon, so Linux mount permissions and container isolation were not exercised. No cloud runner, live registry-backed scan or model-driven dependency repair was qualified.

Supported inputs are npm audit report v2 and package-lock v2/v3. The snapshot identifies the returned report, not a globally versioned advisory database. The receipt proves locked versions fall outside the recorded known ranges; it does not authenticate package downloads or establish absence of unknown vulnerabilities.

## State validation and recovery — 1.6 / D10

`store-schema.ts` validates nested versioned projects, runs, commands, checks, review, integrity, metrics, imports and capabilities before use/save. **Schema 3** prevents older executables from silently accepting runner capabilities they cannot execute correctly. Unknown newer versions remain preserved and report compatibility errors.

Truncated/malformed primary data recovers from a valid compatible backup, retaining the original corrupt bytes and recovery provenance. Invalid backups are skipped; when none is usable, startup reports a recoverable error and leaves the original primary in place. Migration preserves an exact input copy before conversion. Interrupted migration can retry from that copy. Recovery notices are included in full/lightweight state and shown in the UI.

A synced backup exists before primary replacement; backup errors stop the write and surface persistence failure. Lifetime process ownership rejects a second process even when an owner's timestamp is old. Dead ownership can be reclaimed; malformed/interrupted ownership remains preserved for explicit recovery. Same-process stale snapshots cannot overwrite newer history. Closing/reacquiring the last instance is serialized so an acquisition cannot inherit a lifetime lock being released.

`Store.close()` drains writes and releases ownership. API/server/CLI shutdown uses it. CLI saved-state inspection uses read-only mode and does not alter active runs/imports or compete with a live writer. Startup claims ownership before loading credentials. Existing destructive instructions to delete `state.json` have been removed.

Tests cover nested/null records, malformed commands/evidence, truncated JSON, invalid backups, newer versions, interrupted migration, failed backup, stale snapshots, read-only access and actual child-process exclusion/reacquisition. No customer data migration was run.

Recovery uses the newest readable valid backup and retains five rotating snapshots; unsaved changes may be lost. Malformed/interrupted lock recovery requires verifying that no live owner remains before manual recovery. Injected failures and process interleavings were tested; power-loss durability and network filesystems remain unqualified. Schema validity alone does not establish semantic evidence correctness.

## Final validation

Final checks use candidate manifest revision 5. The complete suite passed **590/590 tests, with zero failures, cancellations or skipped tests**, in 687.58 seconds. D01–D10 regressions, typecheck/build, original-checkout preservation and disposable-remote publication failure tests satisfy the P1 exit. This does not establish real-model, live GitHub, cloud-isolation or production-service qualification.

| Check | Result | Local evidence under `integration-audit/saas-2026-11-16-second-batch/` |
| --- | --- | --- |
| Clean dependency installs | Passed at root and application | `candidate-install-root.log`, `candidate-install-app.log` |
| Final typecheck | Passed | `candidate-typecheck-final-2.log` |
| Production build | Passed | `candidate-build-final-2.log` |
| Complete test suite | **590 passed, 0 failed, 0 skipped** | `candidate-tests-final.log` |
| First-batch browser regressions | Passed at 1280 px and 390 px | `candidate-browser-first-final-2.log` |
| Second-batch browser scenarios | Passed at 1280 px and 390 px | `candidate-browser-second-final-2.log` |
| Source/HEAD/index/UI preservation | Passed; exact generated declaration change recorded separately | `source-verification.json` |
| Whitespace | Passed | `whitespace-final.log` |

Both final browser suites report no collected page errors. Final screenshots of the mobile publication dialog, desktop follow-up dialog and mobile stale-dependency panel were visually inspected. Earlier screenshot/results artifacts are retained under `browser-artifacts-before-final-rerun-v4/`; final screenshots and structured results are under `candidate-source/patchrecall/test-results/`.

Reproduce with a clean root `rtk npm ci`, then from `patchrecall/`:

```text
rtk npm ci
rtk npm run typecheck
rtk npm run build
rtk proxy npx tsx --test --test-concurrency=4 tests/*.test.ts
rtk npm run test:browser:saas
rtk npm run test:browser:saas:second
```

Environment: Windows, Node v26.13.0, npm 11.20.0, Playwright 1.65.1 and installed Chrome. Browser suites use the production build with intercepted APIs and temporary local servers; they do not open an application Store. Other platforms need a supported browser installed or `BROWSER_CHANNEL` configured.

The first full candidate run is retained in `candidate-tests.log`: **587 tests, 574 passed, 13 failed**. Those failures were incomplete synthetic persisted fixtures in folder-imports, phase-patch and smart-context tests. Fixtures were completed without removing assertions or weakening the schema; the corrected three suites passed 43/43. Later final-audit fixes cover remote-head resume, the installed GitHub CLI query contract and ownership release/reacquisition.

Focused final checks passed 42/42 publication tests, 17/17 dependency tests, 17/17 store tests and 8/8 publication-API recovery tests. The final complete suite includes them. `verification-summary.json` records parsed historical/final counts, browser results, source counts, limitations and SHA-256 checksums of final evidence and documentation.

## Migration, rollback and remaining work

Keep state backups, migration copies and publication journals with their run/worktree evidence. Completed external effects are recovered from journals; deleting them would remove reconciliation evidence. Older publication clients must prepare an operation and send its digest with explicit confirmation.

To roll back source, restore only this batch's changed files from `baseline-source/` and remove only its listed additions after checking for subsequent edits. Do not reset to HEAD or replace unrelated UI work. An older executable must use a compatible preserved state copy in a separate data directory; do not downgrade the live schema-3 state or discard newer capability evidence.

Source rollback does not reverse GitHub effects. An older state copy may lack newer publication receipts; reconcile retained journals and existing PRs before permitting further publication.

Package 0.2 decisions and P2–P7 remain outstanding. The next implementation work is 2.1 execution/storage ports and 2.2 job/event/evidence/approval contracts, alongside 0.2 decision records. Hosted identity/storage, actual local/cloud runner qualification, current real-model success and production release gates remain later work.
