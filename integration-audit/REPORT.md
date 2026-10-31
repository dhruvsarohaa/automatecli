# Canonical project and consolidation audit

Completed: 31 October 2026

The Documents checkout is the canonical project. Both folders contained useful, complementary work; selecting a folder by its last commit would have lost features. The combined implementation is in Documents on branch **codex/consolidate-project**, with the application under **patchrecall/**. The changes remain uncommitted and reviewable.

| Address | Project | Current purpose |
| --- | --- | --- |
| http://127.0.0.1:3106 | Documents | Combined project with Passes 0–6 and both feature families |
| http://127.0.0.1:3107 | b042 worktree | Reference for comparison |
| http://127.0.0.1:3105 | Original b042 production server | Preserved running build |

Canonical root: C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2

Reference root: C:/Users/dsaro/.codex/worktrees/b042/project-what-overlaps-with-your-idea-2

Port 3105 was left running and its production cache was not rebuilt. Port 3106 uses this checkout's frontend and backend, an isolated comparison data directory, and a separate webpack development cache. Its source identity and state endpoint were checked. Port 3107 remains available for comparison. [Preview checks](previews.json) record HTTP 200 for all three pages and the matching source roots for both comparison previews.

Future implementation should use the Documents checkout identified by [PROJECT.md](../PROJECT.md).

## UI pass provenance

| Pass | Preserved work and evidence |
| --- | --- |
| 0 | Shared tokens and History theme surfaces; commit a36705e |
| 1 | Workspace spacing and form rhythm; commit 17a0bf3 |
| 2 | Present in the captured source; uncommitted work was preserved rather than inferred from Git HEAD; [captured workspace patch](../unslop-review/pass-2/patchrecall__src__components__workspace.tsx.patch) |
| 3 | Regular Phosphor icons, unfilled ordinary section-icon columns, and controls with at least 44px targets; applied to both folders before consolidation |
| 4 | Connections and Workbench task labels, compact outcomes, original failure/task text and qualified provenance; applied to both folders before consolidation |
| 5 | Documents' native interface/Plex Mono type roles, readable minimum sizes and numeric formatting |
| 6 | Documents' responsive navigation, repository, evidence, memory, History/comparison and performance layouts |

The original Documents Passes 0–6 stylesheet remains an unchanged prefix of the consolidated stylesheet. Restored controls use appended styles in the same system.

The final visual check corrected crowded phase rows: Plan and Edit titles occupy a full row, with status and commit grouped beneath them. Verified, applied and legacy labels retain their meanings. Workbench status chips now also use compact outcomes, while full original reasons remain in the existing explanation/title. History preserves original task punctuation and complete multiline error/review reasons.

The [earlier Pass 5/6 report](../unslop-review/pass-5-6/REPORT.md) describes the retained typography and layout. It reported mixed-version TypeScript failures at that time; the clean TypeScript and production build below supersede that integration result.

## Combined feature inventory

| Area | Combined behavior | Main implementation |
| --- | --- | --- |
| Git project connections | GitHub/local Git imports, durable operation status, cancellation and interrupted-import recovery | [project-imports.ts](../patchrecall/server/project-imports.ts), [projects.ts](../patchrecall/server/projects.ts), [project-connection.tsx](../patchrecall/src/components/project-connection.tsx) |
| Folders without Git | Inspection and selected-file snapshots, source identity, reimport, candidate export and conflict-checked explicit apply | [folder-imports.ts](../patchrecall/server/folder-imports.ts), [folder-source.tsx](../patchrecall/src/components/folder-source.tsx) |
| Repository intelligence | Persistent committed-source inspection, symbols/maps, summaries, issues, claim evidence and resumable exploration | [project-intelligence.ts](../patchrecall/server/project-intelligence.ts), [repository-summary.ts](../patchrecall/server/repository-summary.ts), [repository-studio.tsx](../patchrecall/src/components/repository-studio.tsx) |
| Source questions | Ask repository mode and suggested questions using bounded committed-source context; questions skip setup, checks, review and accepted-memory writes | [question.ts](../patchrecall/server/engines/question.ts), [repository-context.ts](../patchrecall/server/repository-context.ts), [workspace.tsx](../patchrecall/src/components/workspace.tsx) |
| Coding connections | Existing Aider routing, supported signed-in account CLIs, local/compatible endpoints and the structured fixer | [account-tools.ts](../patchrecall/server/account-tools.ts), [aider.ts](../patchrecall/server/engines/aider.ts), [structured-fixer.ts](../patchrecall/server/engines/structured-fixer.ts) |
| Review | Selected-model, Greptile, endpoint/structured reviewer and explicitly skipped review, with required/best-effort behavior and coverage evidence | [selection.ts](../patchrecall/server/engines/selection.ts), [model-review.ts](../patchrecall/server/engines/model-review.ts), [review.ts](../patchrecall/server/review.ts) |
| Execution and evidence | Baseline/candidate evidence, phased execution, preserved failures/attempt receipts and bounded resume behavior | [workflow.ts](../patchrecall/server/workflow.ts), [phase-execution.ts](../patchrecall/server/phase-execution.ts), [run-evidence.ts](../patchrecall/server/run-evidence.ts) |
| Local and graph memory | Persistent SQLite context/outcomes, durable journaling, separately selected graph synchronization/recall, legacy graph search and tombstone-aware deletion | [local-memory.ts](../patchrecall/server/local-memory.ts), [memory-journal.ts](../patchrecall/server/memory-journal.ts), [memory.ts](../patchrecall/server/memory.ts), [memory-explorer.tsx](../patchrecall/src/components/memory-explorer.tsx) |
| Learning | Quarantined fixer/reviewer examples, evidence links and the existing Python curation/training/evaluation/provider pipeline | [learning.ts](../patchrecall/server/learning.ts), [learning-inbox.tsx](../patchrecall/src/components/learning-inbox.tsx), [model pipeline guide](../patchrecall/models/README.md) |
| Settings and readiness | Credentials, account discovery, ownership/privacy scope, explicit execution/review/recall/learning policies and repository setup disclosure | [connections.ts](../patchrecall/server/connections.ts), [project-capabilities.ts](../patchrecall/server/project-capabilities.ts), [readiness.ts](../patchrecall/server/readiness.ts), [engine-settings.tsx](../patchrecall/src/components/engine-settings.tsx) |
| History and performance | Compact outcomes with complete reasons, preserved verification distinctions, comparison and qualified execution metrics | [history-summary.ts](../patchrecall/server/history-summary.ts), [run-metrics.ts](../patchrecall/server/run-metrics.ts), [run-performance.tsx](../patchrecall/src/components/run-performance.tsx) |
| Runtime | Lightweight polling, separate preview caches/HMR, and graceful draining of intelligence, workflow, imports and folder operations | [server/index.ts](../patchrecall/server/index.ts), [workspace-sync.ts](../patchrecall/src/lib/workspace-sync.ts), [comparison server](../unslop-review/serve-compare.cjs) |

These rows describe the implemented union. They do not establish that external providers, accounts, graph services or newly trained weights are operational.

## Compatibility and meaning preserved

- Current settings migrate to schema 2 while preserving legacy graph and implicit Greptile choices. Historical run settings, project IDs, namespaces, saved executable paths and accepted notes are retained.
- Graph synchronization and task graph recall are independent choices. Local-only/disabled graph policy prevents graph health, extraction, recall and synchronization work, including historical journal reconciliation.
- Explicit endpoint/trained/skipped reviewers take precedence over the selected-model reviewer. Private, local-only and restricted scoped review rejects remote reviewer endpoints.
- Required review failures retain the original review error and block. Optional or skipped review keeps the outcome explicitly unreviewed and saves diagnostic evidence.
- A shared [candidateVerified gate](../patchrecall/server/verification.ts) requires passing checks and completed clean review for the same candidate commit. Frontend acceptance, workflow, API, journal and local-memory classification share that gate; questions are excluded.
- Static inspection, model interpretation, applied, verified and legacy states remain distinct, with source/candidate commit stamps. No stronger reliability or speed claim was added.
- Scoped questions reject symlink/alias escapes and use only approved committed source.
- Graph search is an explicit opt-in operation. A failed external deletion remains reported as unconfirmed; a local tombstone can still exclude that fact from future recall. Original graph errors are preserved.
- Learning capture is separate from weight updates. Approval/training remains in the Python pipeline; no browser approval or training API was fabricated.

Credentials and live data were not overwritten or combined. The previews use separate comparison data copies. Source consolidation does not migrate unrelated credential/history stores into one data directory.

## Recovery and source integrity

The [snapshot manifest](before/manifest.json) has **347 entries covering 196 distinct canonical files**. The final [inventory](inventory.json) reports:

- Zero missing audited files
- Zero modified or missing snapshot backups
- Retained original Passes 0–6 stylesheet prefix
- Current hashes and matching snapshot sources for each audited file

The original Documents HEAD was 1ef2815. The integration used common ancestor 112a1c46fa902dcb819ce81b3a5986d15c94e815 and recovered feature history cac2554797b5d014f44be72305a75c32803fdf21 together with the working-tree snapshots.

[Documents patch](before/documents.patch) and [b042 patch](before/b042.patch) preserve pre-consolidation changes. Credentials, live data and caches were excluded from recovery snapshots.

[Foundation resolution](foundation-resolution.json), [application resolution](application-resolution.json), [unique-file restoration](restored-files.json) and [UI feature wiring](wired-feature-files.json) record the integration work. The merge/transformation scripts are one-time audit evidence and should not be rerun against the completed tree.

[Source checks](source-checks.json) confirm a passing Git whitespace check and no conflict markers in application source/tests. Ordinary Git LF/CRLF conversion warnings remain in [diff-check.log](diff-check.log).

## Verification

| Check | Actual result | Evidence |
| --- | --- | --- |
| Full application suite | 269 passed, zero failures | [full-tests.log](full-tests.log) |
| Focused consolidation checks | 53 passed, zero failures | [consolidation-tests.log](consolidation-tests.log), [consolidation.test.ts](../patchrecall/tests/consolidation.test.ts) |
| Python scoring and training/provider pipeline | 20 passed in this consolidation session: 4 scoring and 16 pipeline tests | [scoring tests](../patchrecall/tests/gemini_scoring_test.py), [pipeline tests](../patchrecall/models/test_pipeline.py) |
| Final phase presentation checks | 2 passed after the phase-layout change | [phase-layout-tests.log](phase-layout-tests.log) |
| TypeScript | Passed standalone earlier and in the final production build | [final-build.log](final-build.log) |
| Final production webpack build | Passed compilation, TypeScript, static generation and traces | [final-build.log](final-build.log) |
| Final browser audit | 308 combinations: 22 screens/states × 7 widths × 2 themes | [validation.json](ui/browser/validation.json), [metrics.json](ui/browser/metrics.json), [ui-check.log](ui-check.log) |
| Source/preview integrity | Passed inventory, whitespace, conflict-marker and source-identity checks | [inventory.json](inventory.json), [source-checks.json](source-checks.json), [previews.json](previews.json) |

The focused checks and final presentation checks are additional executions and overlap the full suite; these counts are not a claim of that many distinct tests.

The browser audit covered the six destinations, Plan/Edit phase states, comparison, learning, review coverage, setup, fully opened Connections, graph search/deletion results, folder result/apply, empty Workbench and all three connection modes. Widths were 375, 768, 900, 1100, 1200, 1280 and 1440 pixels in light and dark themes.

There were **zero** page overflows, controls below the 44px target criterion, decorative ordinary-icon wrappers, essential text below 12px, browser exceptions or unknown API requests. The audit measured **112 phase cards** across verified, applied and legacy states in Plan/Edit, with zero squeezed title columns or overlapping title/status/commit evidence.

Interaction assertions include suggested-question drafting, complete original memory disclosures, graph keyboard selection, comparison order/close, labelled checkbox targets, compact status labels and preservation of full failure/task text.

Browser requests used deterministic API fixtures, including synthetic graph search/delete and folder-inspection responses. They did not mutate live project data or call live models. Application tests used temporary repositories, real local subprocess/HTTP behavior and deterministic provider/reviewer stand-ins.

Selected screenshots were inspected visually:

- [Mobile verified Edit phase](ui/browser/workbench-light-375.png)
- [Mobile verified Plan phase, dark](ui/browser/phase-plan-verified-dark-375.png)
- [Mobile applied/legacy Plan phases and compact blocked outcome](ui/browser/phase-plan-applied-light-375.png)
- [Desktop Workbench, dark](ui/browser/workbench-dark-1280.png)

## Practical limits

Live provider/account calls, real Neo4j/Graphiti operations and actual model training were not exercised by this consolidation audit. The checks establish source integration and fixture-backed behavior, not model quality, offline inference, improved speed/cost, or a completed live provider workflow.

Folder apply retains conflict checks and recoverable backups, but it is not a multi-file atomic transaction. Existing execution, privacy, ownership and verification qualifications remain in the product and documentation.

The combined project is available on port 3106. The two reference servers remain running; nothing was published or committed.

