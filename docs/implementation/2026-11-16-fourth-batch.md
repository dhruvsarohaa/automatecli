# SaaS implementation: recovery, capacity and local-model pilot

Batch started 16 November 2026 and completed 17 November 2026 (IST). Packages **2.3–2.5 and the standalone-local P2 exit are complete** under the owner's confirmed **US$0 operating budget**. Final candidate revision 4 passed **752/752 tests with none skipped**, typecheck, production build and all three desktop/mobile browser suites. Model evidence is a descriptive local smoke demonstration; hosted-production and broad quality qualification remain open.

## Preserved starting point

The starting source matches the successful third-batch candidate revision 4: **785 source files compared, zero drift**, with no documentation drift. The fourth-batch baseline preserves 800 files, including the plan and previous reports. HEAD is `fe2f2dc64d248d6f0a74c4155817f86cf40e351b`. Audit records are retained under `integration-audit/saas-2026-11-16-fourth-batch/`.

Final candidate revision 4 contains **799 source files**: 30 changed, 14 added and 755 byte-identical relative to the source baseline. Revision 3 had 24 changed, 14 added and 761 byte-identical files; the six later changes only update test mocks. The plan and implementation reports are hashed separately from the frozen source manifest.

No user repository or application store is used by the pilot. Tests use disposable repositories/stores, local command stand-ins and intercepted browser/model responses. The live pilot uses the already installed Ollama model on this machine, separate settings/history, and retained temporary repositories. No paid model call, hosting purchase, customer publication or production deployment is part of this batch.

## Phase and folder recovery — 2.3

`server/run-recovery.ts` records durable operation intent/results for preparation, setup, baseline, context, editing, candidate capture, validation and review. Journals bind the run, admission/check plan, attempt, implementation plan and source identity. The local artifact adapter synchronizes temporary metadata before atomic replacement. Phase source snapshots and edit receipts are retained.

Startup reconciles journals and offers an explicit continuation; it does not start commands. Completed setup commands are skipped. Interrupted setup requires a declared `restartPolicy: "rerun"`; otherwise recovery refuses automatic replay because arbitrary setup effects may not be idempotent. An interrupted edit can replay only when source remains unchanged, or continue from a matching durable result. A changed admission, plan, attempt or candidate blocks recovery and preserves diagnostics. Checks, review and integrity are invalidated before resuming candidate validation.

Recovery identities cover tracked working-file bytes, index state and nonignored untracked files, including files hidden by Git's assume-unchanged/skip-worktree flags. Hashing streams file content, checks file stability, and rejects captures exceeding 50,000 paths, 64 MiB per file or 256 MiB total. Symlink targets are hashed; submodules remain unqualified and cause an explicit refusal. Read-only stages also require stable source identity across execution, preventing a check or review from silently changing a hidden tracked file.

`server/folder-apply-journal.ts` adds source-bound per-path intents and hash-linked receipts for original claims, candidate installation and backup restoration. Recovery previews show changed/restored/conflicting paths and verified backup availability. Restoration requires explicit confirmation bound to the operation revision/digest, candidate and snapshot. It claims files before restoration and rechecks identity so an intervening user edit or deletion is preserved. Missing source at an ambiguous installation boundary is a conflict requiring manual reconciliation; a verified backup alone cannot justify recreating a file the user may have deleted. Claimed originals with changed identity are preserved and cannot authorize restoration of stale bytes.

The dashboard exposes resumable execution and an explicit folder-backup recovery preview. Existing publication recovery continues to use its separate exact-commit intent/result journal. Process-termination tests exercise setup/edit/check/review boundaries and folder apply/restore interruption. These checks qualify process restart on the local filesystem; they do not establish power-loss durability, hostile-filesystem isolation or hosted lease recovery.

## Model capacity and scheduling — 2.4

`server/model-capacity.ts` records advertised context, loaded runtime context, the operator cap, response reservation, input allowance and a conservative UTF-8-byte estimate. Runtime context can reduce the bound; advertised capacity cannot raise it. Missing metadata uses an explicitly unverified 4K default. Oversized input is refused before generation. Missing/unknown completion metadata and response-limit termination cannot be accepted as a complete answer.

`server/model-scheduler.ts` shares a local filesystem lease across processes and normalizes native/OpenAI-compatible routes and loopback aliases to the same endpoint identity. Participating analysis, planning, editing, review, readiness and CLI/evaluation calls use one generation lease per endpoint. Queue waits are bounded and cancellable; telemetry records queue, metadata, raw request and retry-wait time separately. Dead-owner locks can be reclaimed. A busy endpoint produces an actionable refusal, without switching to a paid or cloud model.

The Aider local-model gateway enforces the same capacity and completion rules for external-tool calls, including legacy Ollama settings. Overlapping generations within one tool's held lease receive a bounded 429. Unsupported context fields are refused rather than bypassing the text budget. This coordinates participating AutomateCLI calls; arbitrary outside clients and opaque account-CLI provider internals are outside that local lease contract. The exercised gateway profile is plain loopback Ollama without authentication; authenticated local reverse proxies and live hosted-provider behavior remain unqualified.

## Reproducible local-model pilot — 2.5

`cli/local-pilot.ts` provides a separate production-workflow smoke series with real planning, scoped editing, configured checks and required review. Every invocation creates a new retained directory; failed attempts are not replaced. Current invocations capture code/dependency hashes, hardware/runtime, Ollama inventory/model digest, settings/project admission, planning/edit prompts and responses, run store, phase receipts, checks and review response/coverage artifacts. Older attempts without this source provenance remain diagnostic evidence. The registered evaluation/comparison protocols remain separate.

The observed profile is **qwen2.5-coder:7b**, Q4_K_M, model digest `dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364`, with Ollama **0.40.16**. This Windows x64 machine has an Intel i5-1135G7, eight logical CPUs and approximately 16 GiB RAM; the loaded model reports CPU-only execution (`size_vram: 0`). The loaded context is **4096 tokens**, while the model advertises **32768**. The pilot reserves 512 output tokens and 256 framing tokens, leaving a conservative 3328-token input budget. Model calls use the selected loopback endpoint; graph recall and learning are disabled.

The retained exploratory series includes basic bug repair, regression-test creation, an offline dependency-manifest fixture, no-change, deliberately bad-candidate review and an oversized unsupported task. The dependency fixture tests manifest editing only; it does not qualify a live registry/advisory fix or installed dependency behavior. Earlier attempts include a Windows Git worktree-path failure, extra/plausibly wrong planning phases, path-policy violations, capacity refusals, busy endpoints, malformed review and incorrect review findings. They remain part of the record.

The diff-only reviewer first treated successful addition as an informational finding, then called the requested correction a regression. The supported full-source local reviewer subsequently completed a clean review bound to the exact candidate/check SHA. This is a smoke demonstration, not an estimate of broad repair accuracy or reviewer precision. A single small repair, repeated fixture attempts and this case series do not establish a confident 95% service rate. No 30-run reliability series or registered SWE-bench qualification is claimed.

The completed exploratory series [2026-11-16T17-48-40-151Z-all](../../integration-audit/saas-2026-11-16-fourth-batch/pilot/series/2026-11-16T17-48-40-151Z-all/results.json) records:

| Case | Actual outcome |
| --- | --- |
| Basic arithmetic bug | Eligible changed candidate; checks and complete full-source review match its SHA. |
| Added regression tests | Eligible candidate; two Node tests pass and review/integrity match. |
| Offline dependency manifest | Eligible `1.0.0` → `1.0.1` fixture edit; no registry/advisory qualification. |
| No change needed | Completed with no proposal; ineligible for publication. |
| Deliberate arithmetic regression | Passing shallow check, one medium-severity review finding; ineligible. |
| Oversized task | Blocked at the capacity guard: 12,816 estimated input tokens exceed the 3328-token allowance. |

Five source files changed after that exploratory series's provenance capture. Its results are retained smoke diagnostics; the frozen-candidate run is the final source-bound repair evidence.

The [frozen revision-3 repair](../../integration-audit/saas-2026-11-16-fourth-batch/pilot/frozen/2026-11-16T18-03-27-611Z-bug/results.json) completed with eligible candidate **`5e296c2cab111e7d576b6049a5bab0c650d81bd6`**. The baseline check failed on subtraction; the candidate check passed on addition, full-source review had zero findings with complete coverage, and checks/review/integrity/Git identities match. [Pilot verification](../../integration-audit/saas-2026-11-16-fourth-batch/pilot-summary.json) confirms all **111/111 captured execution-source hashes** match both the executed revision 3 and final revision 4, the model digest/inventory match, and command/log/manifest binding is valid. All **708 non-test manifest entries** are unchanged between those revisions; only six test fixture paths differ. The original pilot ledger remains revision 3. The sole build-generated byte exception is the exact two Next declaration import changes from `.next/dev/types` to `.next/types`, verified separately against canonical manifested bytes. All nine exploratory series and 19 cases remain recorded, plus this frozen-source success.

The frozen run records three workflow model calls: 169,302 ms of raw request time, 10 ms queue time, 54 ms metadata time and zero retry wait. The full workflow took approximately 192 seconds. These are one CPU smoke run's timings under the recorded machine load, not a latency or reliability service promise. Captured planning/edit text calls (two) are separate from the three workflow calls, because review uses its own adapter.

After the frozen model work finished, the owner requested the model be turned off because of memory pressure. The task-owned Ollama server and workers were stopped; the endpoint no longer responded and all three process IDs were absent. [Shutdown verification](../../integration-audit/saas-2026-11-16-fourth-batch/model-shutdown-verification.json) records the checks and available memory. Remaining deterministic/browser validation runs with the model off.

## Validation and limits

The final clean-candidate suite passed **752/752 tests**, with zero failures, cancellations, skips or TODOs. All 17 process-termination cases, 16 folder-recovery cases, four source-identity cases and ten capacity/scheduling cases pass. Typecheck, production build, whitespace/source preservation and three browser suites passed. Desktop and mobile recovery confirmation screenshots were visually inspected; long paths, required consent and disabled restore controls fit without page overflow.

| Check | Actual final evidence |
| --- | --- |
| Root/app clean installs | Revision 3 passed; preserved original exits carried forward with exact package/lock, installed-lock and cwd equivalence proof. |
| Typecheck / production build | Passed on final revision 4. |
| Full suite | 752 passed; 0 failed/cancelled/skipped/TODO, revision 4. |
| First / second / fourth browser suites | Each passed at 1280/390 px; zero page errors. Recovery includes explicit restore consent, Escape/reopen and validation resume. |
| Source / whitespace | HEAD/index, baseline copies and 50 protected UI/previous-report files preserved; zero unexpected working/candidate drift. Only exact build-generated Next declaration import changes allowed. |
| Real-model smoke | Exact eligible repair, original executed revision 3, 111 source hashes and 708 non-test entries independently matched to final revision 4. |
| Model shutdown | Task-owned server/workers stopped; process absence and closed endpoint verified. |

[Actual check ledgers](../../integration-audit/saas-2026-11-16-fourth-batch/check-results.json), [source verification](../../integration-audit/saas-2026-11-16-fourth-batch/source-verification.json) and [evidence checksums](../../integration-audit/saas-2026-11-16-fourth-batch/verification-summary.json) retain the final bindings. Logs live in the same audit directory as `candidate-{typecheck,build,tests}-final.log` and `candidate-browser-{first,second,fourth}-final.log`. Intermediate failures and interrupted runs are retained separately and are not reported as passing qualification.

The revision-3 full run recorded **752 tests: 733 passed, 19 failed, zero cancelled/skipped/TODO**. It exposed old mock contracts: metadata GET/POST requests reached generation-only handlers, successful fixtures omitted the now-required completion marker, and metadata reads consumed retry/error counters. Six test fixture files were corrected to handle metadata separately, count generation attempts and return complete success envelopes. Policy, credential, source-hash, integrity, retry and failure assertions were retained. The corrected focused suites passed **81/81 tests**: learning 5, endpoint/reviewer 26, readiness 11, Verify 36 and Workflow ports 3. Production/CLI/package/lock hashes did not change after the frozen model pilot; final evidence keeps the original executed manifest/exit and verifies equivalence rather than relabelling it as a later run. Its full errors, original fixture bytes and check records are retained under `revision-3-evidence/`.

The pilot audit helper also passed **19/19 tamper/equivalence checks**, covering changed production source, mismatched inventory/digests, incorrect manifest/log binding and unauthorized generated-file differences. A first summary attempt refused the legitimate Next declaration update; that failed attempt is retained and the final helper allows only the exact independently verified transform.

Earlier candidate typecheck/build attempts exposed two recovery fixture typing errors; their diagnostics are retained. The original unbounded test run was explicitly interrupted after the candidate was superseded, with no passing completion claimed. No prior failure log was replaced with the final successful log.

From a clean copy, install root dependencies, then use these commands from `patchrecall/`:

```text
rtk npm ci --ignore-scripts --no-audit --no-fund
rtk npm run typecheck
rtk proxy node node_modules/tsx/dist/cli.mjs --test --test-concurrency=4 tests/*.test.ts
rtk npm run build
rtk npm run test:browser:saas
rtk npm run test:browser:saas:second
rtk npm run test:browser:saas:fourth
```

Live reproduction is opt-in and needs the separately started installed Ollama profile; it is currently stopped. `rtk npm run local-pilot -- ../local-pilot-records all` creates a new retained series without overwriting existing attempts. Use the recorded model/version/runtime caps and keep other model workloads idle. Windows Chrome is used by the browser harness; other OS/browser/model profiles need their own qualification.

## Migration, rollback and next work

The local Store remains schema 3 with additive optional recovery/capacity fields. Legacy commands have no implicit setup rerun permission. Historical phase receipts using the older source fingerprint may no longer validate; retain them as diagnostics and start a fresh run rather than manufacturing a matching checkpoint. Preserve execution/phase/folder/publication journals, original/candidate claims and verified backups. Rollback must restore only this batch's listed source edits after checking later changes; do not reset the unrelated working tree or downgrade current evidence. An older application version cannot safely infer whether an interrupted filesystem action completed, so reconcile retained journals before applying again.

Hosted identity, tenant storage, dispatch/leases, enrolled runners, isolated cloud execution and production qualification remain P3–P7. Package 0.2's business-country/customer inputs and hosted feasibility remain open. The next work under the zero-spend constraint is to investigate recorded local planning/reviewer failures and expand the local qualification corpus before treating the hosted architecture as a production commitment.
