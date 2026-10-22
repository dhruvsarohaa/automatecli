# Evidence, reproduction instructions, and remaining test gaps

Review date: **22 October 2026, Asia/Kolkata**. The existing application's behavior was inspected without changing its source or live configuration. Original audit reports remain unchanged. No secret values were requested, printed, or copied; `.env.local` and live state were not opened for this review.

## Checks actually run in this review

Run application commands from the workspace's **patchrecall** directory. RTK is the command wrapper required by this workspace.

| Check | Command | Result / what it proves |
| --- | --- | --- |
| Existing automated suite | `rtk npm test` | **31/31 passed**, approximately 71 seconds in this run. Real local Git/process/HTTP behavior with fake AI/review/memory adapters. Does not establish the real Graphiti insertion contract or hosted repair quality. |
| TypeScript | `rtk npm run typecheck` | Passed. Static typing, not runtime integration or coverage. |
| Installed Graphiti contract | `rtk proxy .\.engines\graphiti\Scripts\python.exe ..\docs\analysis\reproduce_graphiti_contract.py` | Actual installed Graphiti 0.31.1 add_episode/get_by_uuid methods raised NodeNotFoundError for a missing supplied UUID. Database response/tracing substituted; **zero external requests**. |
| Runtime omission probes | `rtk proxy node .\node_modules\tsx\dist\cli.mjs ..\docs\analysis\reproduce_runtime_findings.ts` | Passed the assertions that reproduce the defects. Uses temporary repositories/state and deterministic fake engines. See grouped results below. A successful reproduction script means the defect is present, **not fixed**. |
| Source/archive snapshot | From workspace root: `rtk proxy python docs\analysis\capture_source_snapshot.py` | Compares all 45 listed application source hashes against the existing source manifest, fingerprints original audit documents/selected dependency files, and checks archive integrity/current contents/excluded paths. See source_snapshot.json. Does not scan all possible secret formats. |

Earlier production-build, Python syntax, browser screenshots, GitHub clone, authentication, Neo4j read, and embedding results are historical evidence in outputs/patchrecall-verification.md. They were not all repeated in this review. No live model text/extraction, Greptile review, Neo4j write, Docker execution, new installation, external advisory scan, or POSIX process-kill test was performed. No new blanket production-readiness claim is made.

## Executed reproduction results

The TypeScript script leaves its small audit fixtures under the OS temporary directory, not registered in the running application. It does not call GitHub or any hosted engine. The candidate-review response is explicitly a fake clean response so the validation/provenance defect can be isolated.

| Finding | Observed result | Important boundary |
| --- | --- | --- |
| F02, candidate validation identity | Baseline exit 1; candidate check recorded exit 0; workflow reached awaiting_memory; same configured command against the committed candidate returned exit 1. | The check verified addition and then changed source to multiplication. Actual Git/process workflow; fake Aider/review/memory. An initial fixture reset to exactly the original source correctly blocked for no diff; it was adjusted to leave a distinct failing candidate. |
| F03, simultaneous finish | Both finish promises fulfilled; two launches dispatched. | Launch callback was intercepted/count-only after a settled reviewed fixture. This proves duplicate dispatch, not the precise outcome of two concurrently running hosted operations. |
| F07, failed-attempt file provenance | A failing edited candidate has a real diff but changedFiles remains empty. | Demonstrates missing provenance, not lost diff text. State still retains the diff. |
| F06, paused journal reconciliation | One valid pending record with 8 attempts; restored run has zero receipts after automatic flush. | A manually constructed valid restart-state fixture, not a physical-power-loss experiment. |
| F05, corrupt journal isolation | Adding one malformed matching JSON file causes forced flush to reject. | No real journal was corrupted. |
| F10, manifest precedence | CMakeLists.txt plus tools/helper.py yields Python. | Deterministic detector call, not a full CMake build. |
| F11, review contract ambiguity | Completed outer/failed inner status with empty findings is accepted; empty findings suppresses populated comments. | Synthetic protocol inputs. No assertion that the real Greptile CLI emits either shape. |
| F01, Graphiti first insert | NodeNotFoundError after one empty episode lookup. | Real installed library logic, fake DB/tracing, no model call. Does not validate a proposed repair to the bridge. |

Machine-readable records: [runtime_reproduction_results.json](runtime_reproduction_results.json), [graphiti_contract_results.json](graphiti_contract_results.json), and [source_snapshot.json](source_snapshot.json).

## Regression coverage that should be added when fixing the findings

1. **Real dependency contract:** first Graphiti episode creation, absent/present UUID, replay after remote success but before local receipt persistence, multiple partial graph writes, and retrieval of an accepted convention. Use a disposable database/namespace for integration coverage; keep a fast offline library-contract test too.
2. **Exact candidate evidence:** check rewrites source after asserting success, formatter/snapshot changes, staged modifications, untracked test inputs, commit-hook changes, tests removed/weakened by an edit, and SHA/tree identity attached to every result.
3. **Operation serialization:** duplicate finish; finish+remember; fix+finish; actions arriving while Git checks are pending; new-run admission during those waits; cancellation during each phase; stale run-version updates.
4. **Process/crash lifecycle:** actual SIGTERM/restart across each persistence window; children/grandchildren ignoring termination; awaiting final journal capture; app exit while extraction is in progress; failing disk writes and corrupt state; state/journal reconciliation independent of retry eligibility.
5. **Journal recovery:** one corrupt record alongside healthy records; orphan receipts; already-synced/paused/not-due receipts missing from state; malformed schemas; same-record concurrent captures; two processes targeting the same data directory; manual retry versus timer retry; model settings changed between attempts.
6. **Provider adapter behavior:** blank text with HTTP 200; refusal/tool-only/invalid JSON outputs; rate limits; transient errors; malformed embedding length/type; embedding model changed with existing graph; provider-specific constructor/import failures; missing coding-provider credentials despite other health checks.
7. **Repository ecosystems:** one representative committed project per detected ecosystem, mixed-language helper scripts, nested workspaces, npm/pnpm/Yarn versions and integrity specs, Maven/Gradle wrappers, no-test projects, native dependencies, submodules/LFS, private packages, dirty manifests, detached HEAD, paths with spaces/non-ASCII/case differences, and POSIX executable permissions.
8. **Security boundaries:** harmless file/key sentinels in engine/build environments, inherited Aider config and Git hooks, symlinks, explicit interpreter commands, network access in containers, tracked credentials and generated artifacts, payload/command limits, same-user API access versus browser-origin protections. Use controlled fixtures; do not test by exposing real credentials.
9. **Review protocol:** recorded sanitized responses from the actual installed CLI, contradictory status envelopes, competing findings/comments, missing/unknown terminal state, malformed field types, supplied review/head/base identities, stderr/stdout interleaving, and timeouts.
10. **Frontend behavior:** turn the manual fixture checks into executable browser regressions for before/after evidence, keyboard/focus, source anchors, slow/cancelled requests, legacy runs, stale search responses, pending graph state, concurrent tabs, large output/history, and accessible responsive tables. The screenshots alone do not run those tests.
11. **Packaging/deployment:** new-machine setup, correct env precedence/custom data root, installer during a running app, archive allowlist/secret scan, dependency/license inventory, image compatibility, and migration/backup restoration.

## AI/ML evaluation that is still absent

The problem is automated code repair/implementation with evidence-aware retrieval. The data should be committed buggy repositories/tasks, baseline output, expected behavior, hidden regression tests, and separately labeled useful/irrelevant/stale memory. Avoid evaluating on the same fixture used to author the prompt or claiming the regression tests cover requirements they do not express.

Use at least these comparison conditions under the same model, task set, and attempt/token budget:

| Condition | Purpose |
| --- | --- |
| Aider with task only | Existing-engine baseline. |
| AutomateCLI without recalled memory | Measures orchestration/diagnostic contribution. |
| AutomateCLI with relevant approved context | Tests whether retrieval improves outcomes. |
| AutomateCLI with stale/irrelevant/conflicting context | Tests whether memory can harm a repair. |

Measure task success on hidden checks and human patch review, new regressions, inappropriate test weakening, untouched-original guarantees, attempt count, elapsed time, tokens/cost where available, review findings acted on, retrieval relevance/provenance, graph sync recovery, and false success/false failure rates. Report dataset size, environments, model identifiers, prompts, budgets, failures, and uncertainty. No accuracy or memory-improvement percentage is currently supported.

Feature requests with a passing baseline belong in the set. Demonstrate new behavior with new checks; preserving old checks alone is not proof of feature completion. Include outage cases as reliability tests rather than miscounting them as algorithmic repair failures.
