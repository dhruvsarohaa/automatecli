# SaaS implementation: first batch

Date: 16 November 2026. Packages **0.1, 1.1, 1.2 and 1.5 are complete** with deterministic acceptance evidence. P0 as a whole and P1 as a whole are not complete.

## Preserved baseline — 0.1

The source HEAD was `fe2f2dc64d248d6f0a74c4155817f86cf40e351b`. The starting tree already contained unstaged application changes and untracked contribution/security modules. No release commit or branch was assembled from an assumed clean HEAD.

The local evidence directory, `integration-audit/saas-2026-11-16/`, contains:

- `baseline-manifest.json`: SHA-256 inventory of 744 source files, source HEAD and Node version.
- `initial-status.txt`, `initial-staged.patch`, `initial-unstaged.patch`: the original Git state. The initial index had no staged changes.
- `baseline-source/`: copied tracked sources plus the existing untracked contribution/security implementation, tests, checker and root dependency manifests. Both dependency locks are included.
- `baseline-typecheck.log`, `baseline-tests.log`, `baseline-build.log`: results from a fresh install in that source copy.

The fresh baseline reproduced **525 tests: 524 passed, one failed**, specifically the obsolete Engines navigation assertion. Typecheck and the production build passed. This is both the historical audit result and a newly reproduced result; it is not presented as a green baseline.

Untracked presentation output, Claude configuration, review screenshots and personal profile work were left in place and excluded from the application source export. Ignored local data, credentials, engines and dependency directories were not copied. Application stores were not opened by the browser tests.

`source-verification.json` compares the baseline, clean candidate and current working tree. All **751 candidate source files** match the working tree at candidate manifest revision 2. Relative to the captured source, this batch changes 55 files and adds seven; 689 remain byte-identical. HEAD and the index are unchanged. The landing page, layout, CSS and unrelated UI customizations checked by the verifier are preserved. The pre-existing project-readiness component changes only its recovery label from “Open Engines” to “Open Connections.”

Both validation builds regenerated `patchrecall/next-env.d.ts`, changing only its two type imports from `.next/dev/types/` to `.next/types/`. These exact generated differences are recorded separately, not treated as source drift. The working-tree declaration remains untouched, and its original bytes are also retained in `next-env.original.d.ts` with the original manifest hash.

## Candidate eligibility and integrity — 1.1 / D01, D07

`server/verification.ts` provides one eligibility result with explicit reason codes. Generated repairs, Verify, contribution previews and actions, accepted conventions, memory outcomes, candidate styling and performance counts use it. Passing checks must identify the candidate and match the recorded command plan. Incomplete, failed, skipped or mismatched review cannot qualify.

Both workflow paths now inspect the complete base-to-candidate Git diff and save `integrity-<attempt>.json` plus an additive `Run.integrity` receipt containing base SHA, candidate SHA and flags. The inspection covers deleted and renamed-away tests, lost assertion lines, common skipped/focused/pending controls, and test-runner configuration changes. Unsafe generated candidates retain checks, review and diagnostics, and can be repaired in another bounded attempt. Added regression tests remain eligible when the other evidence passes.

Historical runs lacking this receipt cannot gain a new Verified or accepted-outcome claim. A stored success with insufficient current evidence is displayed as blocked without overwriting its original stored verdict. Existing accepted notes remain editable under the existing historical-note rules. No history is silently migrated or discarded.

Tests: `candidate-eligibility.test.ts`, `verify.test.ts`, `workflow.test.ts`, contribution suites, memory suites and receipt/presentation suites. Disposable Git repositories and command stand-ins cover publication rejection without mutating GitHub. The generated-repair regression confirms that original source and HEAD remain unchanged.

Limits: this is a conservative deterministic inspection, not proof against every semantic weakening. Legitimate test configuration changes can also require human assessment and cannot bypass the eligibility gate. Publication still reauthors commits; stable final publication identity and reconciliation remain package 1.3 work.

## Contributor rules and approvals — 1.2 / D02

The two audit sentences are now bans. Classification distinguishes a ban, conditional permission, disclosure, explicit permission, ambiguity and no rule found. Read completeness is separate: failed listing, failed file reads, too many policy files, oversized documents or an unresolved base branch block publication. Source file, line and quoted text remain available.

Normal PRs and follow-ups read the current **local base-branch** policy snapshot. The approval API carries its SHA-256 digest; changed policy invalidates an earlier preview. Conditional and ambiguous AI rules need a visible explicit confirmation. CLA confirmation and DCO sign-off apply to follow-ups as well. Conventional-commit guidance and PR templates remain supported.

Tests cover both audit bans in both publication paths, read failures, changed-policy approvals, conditional/ambiguous permission, DCO, CLA and existing real-project wording.

Limits: text matching does not establish legal compliance. This batch does not fetch and reconcile new remote policy/head state; that belongs with package 1.3. Old publication clients must fetch a new preview and send its policy digest.

## Project drafts and recovery navigation — 1.5 / D08, D09

The composer keeps task text, task kind, security package and follow-up parent together under the project ID. Switching projects restores the corresponding draft. Deleted projects lose their drafts. Empty drafts and read-only modes clear change-specific metadata. Delayed start responses cannot erase a newer draft or select a run in another project. Failed submissions retain input.

The UI keeps the existing IBM Plex Sans/Mono typography and current surfaces and controls. Timeout guidance and the navigation share the Connections destination. The recovery link opens `/workspace?view=connections#model-timeout`, expands Advanced settings, scrolls to the input and focuses it. Old Engines directions in active CLI/API recovery text were updated.

Tests: `project-drafts.test.ts`, `model-timeout.test.ts`, and `tests/browser/saas-first-batch.ts`. The browser suite uses the production Next build with intercepted, deterministic API responses at desktop and mobile widths. It exercises project switching, security and follow-up payloads, delayed responses, retained drafts and keyboard activation of the recovery link.

## Verification and reproduction

Environment: Windows, Node `v26.13.0`, npm `11.20.0`. Playwright `1.65.1` is a pinned development dependency. Browser tests use installed Chrome on Windows; on other systems install the Playwright Chromium browser or select a supported channel with `BROWSER_CHANNEL`.

Run the root `npm ci`, then from `patchrecall/`:

```text
rtk npm ci
rtk npm run typecheck
rtk npm run build
rtk proxy npx tsx --test --test-concurrency=4 tests/*.test.ts
rtk npm run test:browser:saas
```

The clean candidate export and versioned hash manifests are under `integration-audit/saas-2026-11-16/`. Logs retain failed attempts as well as successful reruns. Final checks used candidate manifest revision 2:

| Check | Result | Local evidence |
| --- | --- | --- |
| Clean dependency installs | Passed at repository root and application | `candidate-install-root.log`, `candidate-install-app.log` |
| Typecheck | Passed | `candidate-typecheck-final.log` |
| Production Next build | Passed | `candidate-build-final.log` |
| Full deterministic suite | **534 passed, 0 failed, 0 skipped**; 628.68 seconds | `candidate-tests-final.log` |
| Production browser suite | Passed at 1280 px and 390 px | `candidate-browser-final.log` |
| Working-tree/source preservation | Passed, with exact generated declaration differences recorded | `source-verification.json` |
| Git whitespace check | Passed; only normal LF/CRLF warnings | `git diff --check` |

The initial candidate run had three failures: two success fixtures needed the newly required integrity receipts, and CLI doctor still used the obsolete Engines label. Those were corrected before the final complete suite. Browser mock-shape failures were also corrected before the successful browser run. The original failed logs remain available.

`verification-summary.json` records the completed package IDs, parsed baseline/final test counts, browser outcomes and SHA-256 hashes of the final evidence files.

The final browser run passed at **1280 px and 390 px** with no collected page errors or horizontal document overflow. All four screenshots were visually inspected; the timeout field is visible, expanded and focused after following the recovery link. Screenshots and structured results are under `candidate-source/patchrecall/test-results/saas-first-batch/`. These are deterministic fixture-backed browser checks, not live-model or GitHub integration results.

## Rollback and remaining work

Changes are additive to the local record shape; no destructive data migration ran. To roll back this batch, restore only its changed source files from `baseline-source/` and remove only its listed new application files, after checking for subsequent edits. Do not reset the repository to HEAD: that would discard the pre-existing contribution, security and UI work. Keep current local data and diagnostic receipts.

`source-verification.json` lists the exact 55 changed and seven new application/source files. The implementation report and plan status update are separate documentation changes. The original generated declaration is available in `next-env.original.d.ts`; leave the current working-tree declaration alone unless an independently justified change requires it.

Next batch: **1.3** resumable publication and remote-head reconciliation, **1.4** source-bound dependency evidence and runtime checker packaging, **1.6** nested store validation/recovery and single-writer enforcement. Package **0.2** decisions and all P2–P7 service/model/qualification work remain outstanding. No SaaS, real-model quality, cloud isolation or production-release claim follows from this batch.
