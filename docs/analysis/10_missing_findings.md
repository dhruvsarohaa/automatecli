# Material findings Gemini missed

22 October 2026. Paths below are relative to the workspace root; line numbers identify the snapshot in `source_snapshot.json`. These are findings, **not implemented fixes**.

Priority: **P1** = resolve before claiming reliable live repair/memory or offering unattended operation; **P2** = important reliability/security/compatibility work; **P3** = evaluation, maintenance, and product limitations. “Reproduced” means the specific offline fixture below ran; it does not mean a live provider or adversarial production exploit was exercised. Source-only risks are labeled explicitly.

## F01 — P1: new Graphiti episodes use the wrong UUID contract

**Reproduced against the installed dependency.** `patchrecall/python/memory_bridge.py:67` calls `add_episode(... uuid=request.get("episodeId"))`; `server/memory-journal.ts:57` always supplies a new stable identifier for a new journal record.

Installed `graphiti-core==0.31.1`, `graphiti_core/graphiti.py:1445` selects `EpisodicNode.get_by_uuid(driver, uuid)` when UUID is supplied; it creates a new `EpisodicNode` only when UUID is absent. `nodes.py:388` raises `NodeNotFoundError` for an empty result. The method rethrows rather than creating that missing episode.

**Impact:** a first synchronization for a genuinely new journal episode fails even with good provider quota/database access, unless something else already created that UUID. Repeated retries do not repair the contract. Local journal retention still works, but graph extraction/recall cannot be declared ready. This is separate from historical HTTP 503 failures.

**Proof:** `reproduce_graphiti_contract.py` uses the real installed methods with a fake empty database response. Result: one database lookup, `NodeNotFoundError`, zero external requests, before any extraction. It tests library semantics rather than merely checking that the signature accepts a `uuid` parameter.

**Remedy:** implement an API-compatible episode creation/replay protocol. Options require careful verification: explicitly pre-create a properly initialized episode with the stable ID before processing it, or let Graphiti create an episode and persist/reconcile the returned ID. Do not just remove the UUID and retain an exactly-once claim; a crash between remote creation and receipt persistence can duplicate work. Add a real-library first-insert and interrupted-replay test, then a live disposable-namespace test.

## F02 — P1: candidate checks can validate one tree and commit another

**Reproduced.** `server/workflow.ts:159` runs checks and later `:173` stages/commits the resulting working tree. `assertBaselineSource` protects only preparation/baseline. There is no equivalent immutable candidate-tree check around candidate validation or commit hooks.

The offline fixture starts with broken subtraction. Fake Aider changes it to correct addition. The configured check validates addition successfully, then rewrites the source to incorrect multiplication and exits zero. The workflow commits the multiplication, obtains a fake clean review, and reaches `awaiting_memory`. Re-executing the **same command against that committed candidate returns exit 1**.

**Impact:** even an authentic exit-zero result need not belong to the reviewed/remembered candidate. A formatter, snapshot updater, code generator, concurrent file modification, or commit hook can cause this without a malicious LLM. Existing SHA checks protect review-time HEAD identity, not which tree was actually tested.

**Remedy:** freeze the full candidate snapshot, validate that snapshot, reject unexpected tracked/staged changes caused by checks/hooks, and associate results with its tree/commit hash. Account for relevant untracked inputs and explicitly separate intended generated-source steps. Re-run validation after any permitted source regeneration. Add regression coverage for this reproduced case and commit-hook mutation.

## F03 — P1: action dispatch has a check-then-await concurrency window

**Reproduced at dispatch boundary.** `Workflow.create` sets `starting` before awaiting. `Workflow.action` checks `busy()`/status at `workflow.ts:206`, then awaits Git calls before registering a controller. The finish branch does not revalidate status or acquire a reservation after those awaits.

Two concurrent `finish` calls both pass the initial checks and both dispatch. The reproduction wraps only `launch` to count dispatches, preventing actual duplicate background tasks: **two fulfilled actions, two launches**. It does not pretend two hosted reviews were executed.

**Impact:** controller entries for the same run can overwrite each other; one task's finally can delete another's controller. Combined finish/accept/repair operations can race status/evidence and undermine the single-run guarantee. Disabling UI buttons is not a server lock.

**Remedy:** atomically reserve the run/global execution slot before the first await for every action, validate expected status/version under that reservation, release on every failure, and make repeated finish requests idempotent. Test concurrent finish, finish+remember, fix+finish, and new-run admission while an action is reserving its slot.

## F04 — P1: shutdown does not await workflow cancellation and journaling

**Source-only lifecycle defect; no real application termination was attempted.** `server/index.ts:27` aborts controllers, stops the timer, calls server.close(), then exits when a separate `store.save()` settles. The actual child termination, `Workflow.launch` catch, artifact persistence, and journal capture are not awaited. `server.close()` completion is also not awaited.

**Impact:** a shutdown can exit before terminal evidence is journaled or the child/process tree is gone. Recovery helps only for states recognized as interrupted running runs; a previously saved cancelled/completed-looking state can evade that recovery route. “Never loses evidence” is not established.

**Remedy:** track workflow completion promises, stop admission, abort, await child cleanup and terminal journal writes, drain store writes, then exit with a bounded shutdown deadline and explicit recovery markers. Add subprocess-level SIGTERM/restart tests, not just changing a saved run's status in a fixture.

## F05 — P2: one corrupt journal record blocks all journal reads/retries

**Reproduced.** `memory-journal.ts:87` reads matching files with Promise.all and unguarded JSON.parse. One syntactically invalid matching record rejects entries(), summary(), and flush(). Startup/timer catches log an error, but healthy pending entries do not proceed.

**Remedy:** validate records individually, quarantine malformed entries with visible recovery evidence, continue healthy entries, and report partial failures. Do not silently delete a bad record. Test malformed/truncated JSON and invalid-but-parseable schemas.

## F06 — P2: startup does not always reconcile journal receipts into state

**Reproduced with a restart-state fixture.** A valid pending journal record with attempts=8 and a run missing its receipt remains absent from `run.memoryReceipts` after load + automatic flush. The journal summary reports one pending record, while the run has zero receipts. flush skips paused/not-due entries before publish.

**Impact:** the local journal and run UI can disagree after partial persistence/recovery. Stable record existence alone does not reconstruct every run receipt.

**Remedy:** reconcile all valid journal receipts to their runs independently of whether synchronization is due. Preserve orphan records visibly if the run is missing. Test journal-before-state crash windows, paused retries, and already-synced records with missing receipts.

## F07 — P2: failed attempts can omit changed-file provenance

**Reproduced.** `workflow.ts:157` records a diff before candidate checks, but changedFiles is filled only after successful validation/commit at `:179`. A failed first attempt can have a real source diff with `changedFiles: []`; later failures can retain the previous attempt's file list. `memory-journal.ts:60` copies that list into the diagnostic episode.

**Remedy:** capture changed-file identities for every attempt, including staged/untracked evidence where appropriate, before diagnostic capture. Associate each artifact and result with the attempt's snapshot. Test failed attempts affecting a different file from a prior reviewed attempt.

## F08 — P2: durability, journaling, and state are not one atomic transaction

**Source-only reliability limits.** Journal contents are fsynced before rename; directory rename metadata is not explicitly fsynced. `Store.save` does not fsync state contents and serializes writes only within one Store instance. JSON loading has no runtime schema validation/migration/recovery from corrupt state. Fixed `.tmp` filenames and no interprocess lock make two app/installer instances unsafe. The engine installer directly rewrites `.patchrecall/state.json` outside Store and ignores the custom data root.

The existing-file branch of capture republishes a receipt without re-synchronizing it immediately. Automatic flush can run alongside a workflow; the active set protects a sync call, not all read/modify/write/capture operations across processes. Recovery is helpful, not a transactional or exactly-once guarantee.

**Remedy:** define crash consistency, reconcile journal/state on startup, use single-writer locking, isolate concurrent record writes, validate stored schemas, add migrations/backup restoration, and make installer updates use the same safe path. Consider SQLite when transactional requirements justify it. Do not claim physical-disk certainty or automatic backups that are not implemented.

## F09 — P2: container mode covers setup/checks, not the entire agent workflow

**Source-verified boundary; not a penetration test.** `project-execution.ts` filters setup/check environment inheritance. `workflow.ts:139` and `:183`, `memory.ts:11`, and Git calls use execute with default inherited environment. Aider runs on the host even when checks run in a container. Git worktrees share repository administration/hooks. Installed Aider reads `.aider.conf.yml` from cwd/git root/home (`aider/main.py:464`); lint/test command settings can execute outside this app's controlled check plan. The wrapper does not supply an isolated Aider config or disable all such routes.

Host scripts can read credential files and modify other user-owned paths despite the environment filter. `shell:false` does not sandbox package lifecycle scripts or a deliberately configured interpreter. Cloning/connecting an untrusted repo must not imply it is safe to run.

**Remedy:** document the trusted-repository boundary, audit inherited engine configuration/hooks, pass minimal per-engine environments, and contain agent/Git/toolchain execution together if untrusted inputs are in scope. Test with harmless sentinel files/keys, never real credentials. Docker limits alone do not establish full workflow isolation.

## F10 — P2: toolchain detection has concrete precedence and compatibility gaps

**Precedence reproduced; remaining items source-verified.** `projects.ts:119` treats any tracked `.py` path as a Python project before considering .NET/CMake. A CMake repository containing `tools/helper.py` is detected as Python/pytest. Other limits:

- One root toolchain is chosen; no general polyglot/monorepo/workspace planner or arbitrary working-directory command option exists.
- Python requirements/uv.lock alone do not trigger detection; Python 3.12 is chosen rather than resolved from all project constraints.
- Standard Maven/Gradle wrappers are not used; Windows executable search accepts exe/com, so common cmd launchers do not satisfy detection. Docker may be selected even when a suitable wrapper/tool installation exists.
- Watch detection is regex-based, not comprehensive; no guarantee all scripts terminate. npm version requests are not enforced, and corepack-integrity-qualified manager specs can fall back to less precise provisioning.
- Root .NET commands can fail without a suitable solution/project at cwd. CMake still needs a compiler/native dependencies. Private package repositories may require credentials/config deliberately absent from filtered environments.
- autoConfigure reads manifests from the original working directory; dirty uncommitted manifest changes can affect the command plan for a candidate created from committed HEAD.
- Frozen command/runtime **selection** does not freeze test file contents, dependency resolution, image digests, network services, or executable versions.

**Remedy:** rank explicit manifests above incidental helper files, detect from the selected committed snapshot/worktree, expose ambiguous choices, support subproject cwd/targets, respect wrappers/version constraints, and expand realistic ecosystem fixtures. Keep manual overrides.

## F11 — P2: review parser tolerates ambiguous schemas without proving the live contract

**Synthetic parser inputs reproduced; no claim live Greptile emits them.** `review.ts:15` chooses the first available status. `{status:"completed",review:{status:"failed",findings:[]}}` is accepted. `:20` chooses the first array, so an empty findings array can hide a populated comments array. Unknown status strings with a recognized empty array also lack affirmative completion validation.

Local SHA stability is valuable, but the response is not matched to an asserted remote review ID/head/base identity if those fields exist. whoami/config success is not proof that Greptile actually analyzed the intended repository/commit or had sufficient credits.

**Remedy:** capture a sanitized real response from the installed CLI, define a versioned contract, reject contradictory statuses, deliberately normalize or reject competing finding arrays, and match response identities where supported. Preserve useful non-JSON/stderr output on failure. Do not infer a live false-clean bug solely from synthetic input.

## F12 — P2: readiness is narrower than successful inference/extraction

**Source-only coverage gap.** `readiness.ts:7` supports automatic model requests only for the shared Gemini route. HTTP 200 for text is accepted without verifying actual text/schema. Reranker metadata is checked but not necessarily inference. Bridge health returns before constructing provider-specific clients or testing extraction/index creation/write permissions. Valid dimensions do not prove the same embedding model/index compatibility after a model change.

Readiness runs after baseline in a new task and does not receive the workflow abort signal; Stop can leave sequential metadata/text probes finishing their own timeouts. Health/search/manual sync can make overlapping requests independently of the single coding-run limit.

**Remedy:** label probe levels, verify usable responses and provider-specific contracts, propagate cancellation, test structured extraction and first graph write separately, and maintain embedding-model/index metadata with an explicit migration policy. Preserve the distinction between an executable being installed, an account authenticated, and a complete operation succeeding.

## F13 — P2: process and shutdown deadlines are not uniformly hard bounds

**Source-only cross-platform risk.** `process.ts:25` sends SIGTERM on POSIX without process-group termination, escalation, or a final completion deadline. A child ignoring the signal, or descendants holding pipes open, may keep the promise alive. Windows uses taskkill, but a nonzero taskkill exit is not handled like spawn failure. Chunk-wise UTF-8 decoding can split multibyte characters. A thrown onOutput callback is not protected in the event handler.

Output uses raw/stdout/pendingLine strings plus event/store snapshots; the character threshold is not a total-memory cap. Build/setup partial output on interruption is carried by CommandExecutionError but not always persisted by callers such as the setup/Aider/review paths before the outer catch. Baseline/check paths have better explicit capture.

**Remedy:** process-group/job handling, bounded escalation, awaited cleanup, safe decoding/callback handling, byte-aware streaming artifacts, and per-caller interruption persistence. Verify Windows and POSIX separately; the current tests ran on Windows.

## F14 — P2: memory scoping is not a correctness, freshness, or erasure guarantee

**Source-verified limits.** A namespace is derived from the lowercased resolved local path (`projects.ts:161`), not a GitHub identity, user, branch, or commit. Different clones have separate memory; branches share it. Lowercasing can conflate case-distinct POSIX paths. There is no automatic applicability check against current commit ancestry/dependencies when recalling a fact.

Normal recall includes automatically checked, potentially unmerged outcomes as well as explicitly accepted conventions. Baseline failures are included inside checked outcome episodes with extraction instructions. Those instructions and the anti-injection preface are useful prompts, not enforceable guarantees against semantic mistakes or prompt injection. `search` filters invalidated edges after requesting eight results, which can yield fewer than eight useful facts.

Deleting a fact removes an edge, not source episodes, journals, caches, or backup evidence. A later replay/extraction can reintroduce related content. No tombstone/complete repository erasure workflow exists.

**Remedy:** explicit memory lifecycle and applicability policy, acceptance/merge/commit metadata in recall, stale-context evaluation, namespace migration strategy, and coordinated deletion/tombstones. Do not describe this as a multi-user personalized trained model.

## F15 — P2: configuration and credential boundaries need precise documentation

**Source-verified.** `store.ts:7` computes dataRoot during module import, while index loads env files later. A PATCHRECALL_DATA_DIR set only inside an env file can miss that initialization; an inherited process environment value is available in time. Startup cwd controls other paths. Installer uses a hardcoded `.patchrecall` location and writes state directly.

Settings have request validation, but saved JSON lacks load validation and `/api/settings` can change while a workflow runs. A run snapshots its settings, while manual journal replay adopts current settings, so credential/model changes affect recovery differently. Endpoint/model changes are not graph migrations.

The UI phrase “Values never leave the local service” is misleading: values are not sent to the dashboard as credential fields, but provider/database authentication necessarily uses credentials externally. Some executable arguments/custom URLs can themselves contain secrets, and state is returned to the local UI. Redaction only knows selected environment values/patterns; raw prompts/diffs/source/artifacts are not universally scanned or encrypted. Windows mode/chmod is not a Windows ACL policy.

**Remedy:** resolve configuration after explicit env loading, validate persisted state, preserve command-only secrets out of exposed settings, clarify authentication/data egress, add encryption/access controls only where the threat model requires them, and avoid publishing account identifiers from local audit artifacts.

## F16 — P2: recovery/data retention have operational growth and cost limits

**Source-only scalability gaps.** Full state includes baseline/candidate outputs and diffs and is serialized for every save and polling response. High-frequency Aider output can queue many full snapshots. Journal summary reparses all records, retry scans can overlap across timer intervals, and there is no general per-user operation rate limit or total token/cost budget. A per-process timeout/attempt budget is not a total workflow cost/time bound.

Worktrees, comparison branches, clones, raw artifacts, and journal payloads are retained without a cleanup/export/archive policy or disk quota. Managed reconnect reuses a checkout without fetching new upstream commits; no submodule/LFS setup path is implemented. These are important usability/storage limits for “any GitHub repo.”

**Remedy:** paginated/lightweight state, append/stream artifacts, debounced state snapshots, backpressure and operation locks, cost/time accounting, disk/branch retention controls, and explicit fetch/update/submodule behavior. Never silently delete user worktrees as a cleanup shortcut.

## F17 — P2: original review leaves deployment/supply-chain checks unperformed

**Coverage limit, not a claimed vulnerability.** Engine top-level versions are pinned, but Python transitive packages, model service behavior, and floating container tags are not a complete reproducibility lock. npm/uv installers download and execute dependency lifecycle behavior. No current registry vulnerability audit, SBOM/license inventory, signature verification, dependency update policy, container image scan, CI release pipeline, or fresh-machine installation test was performed by this review.

The manifest/zip checks verify a defined source snapshot, not absence of all secrets. Generic extra files such as a service-account JSON or private key in an unexcluded source location can be included; archive exclusion assertions occur after writing the zip. A SHA manifest is not a signed release. Existing notices correctly distinguish upstream authorship, but public GitHub visibility does not establish a license for every hosted engine/service.

**Remedy:** explicit distribution allowlist plus secret scanning before archive creation, dependency/license inventory, reproducible engine environments/image digests where needed, clean-machine smoke test, and release verification. Do not claim unresolved dependencies are vulnerable without advisory evidence.

## F18 — P3: no measured repair quality or memory benefit

**Confirmed evaluation omission.** No held-out bug dataset, measured bug-fix rate, regression rate, retrieval precision, stale-memory rate, token/cost/latency measurement, or no-memory/Aider-only baseline is provided. Passing 31 engineering tests is not evidence that the AI system repairs real-world software reliably or that memory improves it.

**Remedy:** evaluate small committed fixtures across representative languages with hidden regression tests and accepted patch review. Compare Aider alone, the orchestration without memory, and the full system under the same model/budget. Include passing feature tasks, failing repairs, irrelevant/stale facts, and outages. Report failures and cost, not an invented accuracy score. See [11](11_verification_and_test_gaps.md).

## F19 — P3: UI readiness/evidence checks are mostly fixtures, not automated release coverage

**Source and evidence review, not a fresh browser audit.** There are manual captured browser checks, but no committed browser test runner/suite for all states, keyboard/focus/contrast/screen-reader behavior, slow requests, concurrent tabs, or large histories. “Enterprise UI” is an opinion, not a verification result. Seven visible stages can show completed diagnosis even when its checks failed; labels/details must keep execution completion distinct from passing tests. The existing UI handles many of these distinctions well, but screenshots cannot prove every interaction.

**Remedy:** retain truthful fixtures as fixtures, add executable browser regressions for diagnosis/comparison/legacy/pending/cancel paths and user task tests, and test accessible semantics/performance at actual viewport/zoom settings. This audit changes no interface.

## What is deliberately not a bug here

- No model training/fine-tuning: pretrained-model orchestration fits the declared project scope.
- Hosted Greptile and optional Aura: valid integrations, provided external data/permissions/availability are disclosed.
- Single-user local access, manual convention acceptance, and no automatic merge/push: intentional product boundaries.
- A passing baseline for a feature task: correct behavior, not missing diagnostics.
- Regex extraction returning no structured observation for unknown output: correct to retain raw evidence rather than invent a message.
- A journal remaining local during a remote outage: valid degraded behavior, provided receipts are truthful and the eventual insertion/recovery contract is fixed.
