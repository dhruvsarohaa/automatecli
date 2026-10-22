# Remediation order and evidence gates

This is a proposed implementation plan, not a list of completed fixes. The application source is unchanged by this audit review. Refer to the matching finding IDs in [10](10_missing_findings.md).

## Gate 1: correct the local invariants

1. **F01: fix Graphiti insertion/replay semantics.** Verify the pinned library contract, define first-create versus reprocess behavior, and preserve a recoverable mapping between journal and episode IDs. Required evidence: absent UUID first insert succeeds, repeated replay is understood/tested, and a real accepted convention can later be retrieved.
2. **F02: bind checks to a frozen candidate.** Define a source-tree/commit fingerprint before validation; reject unexplained mutation by tests, hooks, or concurrent edits. Protect independent regression checks from unreviewed weakening. Required evidence: the supplied check-mutation reproduction no longer yields a passing result for a failing committed tree.
3. **F03: reserve action execution before awaits.** Add one admission/serialization mechanism shared by create/fix/finish/remember/cancel; retain task completion promises. Required evidence: duplicate or competing actions launch at most one appropriate operation and no controller is overwritten/lost.
4. **F04: drain cancellation/journaling at shutdown.** Stop accepting work, abort active operations, await terminal artifact/journal writes and child cleanup, then close/exit with a bounded deadline and explicit recovery marker. Required evidence: real subprocess termination/restart tests across each important phase.

Keep these corrections small and independently reviewable. Do not combine them with rebranding, storage-path migrations, a new UI, or model replacement. Credentials or a paid subscription cannot fix these code contracts.

## Gate 2: make failure recovery truthful

- Reconcile journal receipts on every startup, regardless of retry eligibility; quarantine individual invalid records and continue healthy work (F05/F06).
- Save accurate changed-file/snapshot identity for every failed attempt (F07).
- Add a single-writer persistence policy, stored-schema validation/migration, recoverable backup/restore, and installer coordination (F08/F15).
- Distinguish saved locally, graph processing pending, graph synchronized, paused retry, and unrecoverable local write failure. Do not complete a receipt merely because a method returned without verifying its expected contract.
- Validate embedding/index changes and coordinated forgetting/replay behavior (F12/F14).

## Gate 3: define what repositories and execution modes are supported

- Prefer explicit root manifests over incidental helper files, detect against the selected snapshot, and add representative ecosystem/workspace fixtures (F10).
- Expose unknown/private/native setup requirements without fabricating commands, tests, permissions, or quota.
- Keep “host worktree separation” distinct from “all engines contained.” Review inherited Aider configuration, Git hooks, engine environments, package lifecycle scripts, and Docker mount/network behavior (F09/F13).
- Validate the live Greptile response contract and commit/repository association (F11).
- Document custom data-root/env-file precedence, update behavior, tracked-secret exclusions, cleanup/retention, deployment limits, and supply-chain checks (F15–F17).

## Gate 4: perform a controlled live demonstration

Use a disposable, explicitly authorized test repository and graph namespace. Keep a real patch/commit/test record; never replace live results with the fixture adapters.

1. Confirm the selected coding model produces a usable response and the memory adapter can create/extract/retrieve a new episode. Check actual review entitlement separately; a version or whoami command is insufficient.
2. Commit a small known bug on the test checkout branch. Do not leave the bug only in uncommitted edits or assume an old candidate branch is selected automatically.
3. Connect that local checkout/GitHub clone. Verify baseline failure, supported observed location, and the original checkout remaining untouched.
4. Run a real task. Require a generated candidate, validation tied to its exact snapshot, a genuine Greptile response attached to the expected base/head, and inspection of any findings.
5. Record an explicitly accepted convention. Verify the graph receipt and inspect the actual stored/retrieved fact and provenance, not only the existence of an episode ID.
6. Run a second task in the same repository. Confirm applicable memory is recalled and ignored when irrelevant/stale; do not claim every task necessarily benefits.
7. Exercise one controlled graph outage/recovery and one cancellation. Show pending local retention truthfully, then prove successful eventual synchronization after recovery.
8. Run a feature task with a passing baseline and an independent check for the newly requested behavior.

Use a provider-supported model available to the user's actual account. The prior audit's hardcoded replacement IDs and suggestion to buy a tier were not verified. Avoid calling historical availability a current guarantee.

## Gate 5: report results at the evidence level actually reached

| Label | Minimum evidence |
| --- | --- |
| Implemented adapter | Source wiring and narrow deterministic adapter tests. |
| Installed/connected | Actual version/auth/connectivity check, with date and operation. |
| Live operation verified | Actual inference/review/extraction succeeded for a recorded input and configuration. |
| Live workflow demonstrated | Real repair → exact-candidate validation → hosted review → graph write → later recall, with preserved evidence. |
| Reliable within tested scope | Regression/failure/crash/compatibility tests pass and measured task evaluation supports that scoped claim. |
| Production readiness | Threat model, supported deployment, operational recovery/retention, supply chain, live-service contracts, monitoring, and release evidence have been assessed. This audit does not establish that label. |

For the project fest, describe the contribution as a unified, evidence-driven automation and project-memory workflow around upstream engines. Attribute those engines and the pretrained models. Do not claim model fine-tuning, universal repository support, guaranteed correctness, autonomous merge safety, or measured AI improvement without implementing and evaluating them.
