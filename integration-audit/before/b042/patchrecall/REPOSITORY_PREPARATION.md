# Background repository preparation

Repository understanding runs on the backend while the application server is running. Keeping a browser tab open is not required. Connecting a project starts the existing intelligence service; its background explorer now maintains a durable local source index in `repository-index.sqlite`, alongside the existing local memory database.

## Implemented flow

1. Inventory committed HEAD and fingerprint eligible Git blobs. README documentation is optional. Secret paths, generated/dependency directories and unsupported formats are excluded. Symbolic links/submodules are not followed. The receipt separately reports excluded, skipped, pending and indexed files.
2. Prepare up to eight files per background turn, yielding to foreground work. There is no first-400-file cutoff for this index. Each readable file up to 500,000 bytes is split into 14,000-character source segments. Larger/binary/private-key inputs remain explicitly skipped. A read failure does not prevent processing later files; Refresh analysis can retry failed reads.
3. Persist source segments, search terms, exported symbols and resolved static import edges locally. Static indexing needs no model and continues when model interpretation is paused. JavaScript/TypeScript imports use the TypeScript parser; Python imports and other supported languages use limited static extraction. Dynamic behavior, arbitrary aliases, runtime configuration and external services are not proven by this graph.
4. Interpret one source segment per available background model turn, under the existing disclosure policies. Record responsibilities, interfaces, dependencies, invariants, visible validation evidence and unresolved questions. These are model interpretations, not verified behavior. Overview model work and foreground tasks take priority over new background model calls. Missing model access produces a paused state, not fabricated understanding.
5. Resume after restart using persisted blobs and interpretation records. New commits reuse unchanged files and their segment notes; changed/deleted files invalidate their prepared source and notes. Policy or model changes invalidate the relevant interpretation route. The initial bounded source-preview snapshot is also persisted and reused across candidate worktrees at the same commit.
6. When a feature/repair starts, select source locally using task keywords, symbols and current-commit engineering notes. Expand the selection with static dependencies, consumers and importing tests, up to eight files. The context packet includes paths, excerpts, reasons, coverage and lookup timing. A relevant-file hint does not authorize editing it.
7. Planning and coding receive this packet. Phase/scoped adapters use prepared paths to prioritize fallback source selection, while explicit phase permissions and source hashes remain authoritative. Aider already receives packet files and disables its redundant repository-map generation when a packet is supplied. Fresh candidate file reads, validation and independent review still run.

## Completion and freshness

`covered` means all eligible, readable committed source segments have interpretation records for the selected route. It does not mean every property of the repository is understood. `partial`, `paused`, pending counts and unresolved questions remain visible through the existing exploration result. Static inventory excludes secrets and generated/dependency trees; skipped or unsupported files remain outside coverage.

Retrieval requires the task's base commit. Stale source interpretations are filtered before top-k retrieval, rather than allowed to crowd out fresh matches. Cross-project and scoped-path filtering applies to both source retrieval and graph expansion. Historical checks remain historical evidence; prepared context never replaces current checks or grants a successful outcome.

The backend observes local committed HEAD. It does not automatically fetch new remote commits, inspect uncommitted edits as accepted source, or keep running after the server/machine is stopped. Existing retry/backoff and Refresh analysis control recovery from model failures.

## Verification performed

- 56 relevant regression tests passed across the focused runs, including ten new preparation tests and existing explorer, smart-context, local-memory, README-independent understanding and phase-patch tests. Another 30 overview, engine and workflow integration tests passed (86 distinct tests in total).
- TypeScript typecheck passed.
- Large fixture: 406 readable files indexed beyond the former 400-file boundary; one oversized file skipped; two excluded inputs. Deep source beyond 12,000 characters was retrieved.
- Tests cover restart reuse, one-file incremental updates, deletion, scoped/cross-project filtering, cancellation, foreground priority, backend progress without browser requests, stale-context filtering, persistent candidate snapshot reuse and edit-permission preservation.
- Model calls in tests are deterministic fixtures. No live-provider feature implementation or frontier-product benchmark has been performed for this change.

## Reproducible local latency measurement

Run from `patchrecall/`:

```powershell
rtk proxy node --import tsx scripts/benchmark-repository-context.ts
```

The script uses a disposable synthetic repository, makes no model calls and writes `.patchrecall/benchmarks/repository-context.json`.

Measured on this machine on 30 October 2026, Node 24.15.0, 62-file fixture:

| Measurement | Observed result |
| --- | --- |
| Cold source preparation | 9,199.91 ms; 62 source reads |
| Revision check after constructing a new index instance | 141.48 ms; 0 source rereads |
| Task context packet assembly, 40 samples | p50 33.69 ms; p95 45.52 ms |
| Expected relevant source, entry and test paths | 3 of 3 retrieved |

Cold preparation and warm task retrieval perform different work. Their ratio is not an end-to-end speedup. The small fixture establishes a working retrieval path and local timing only; it does not establish ranking accuracy on real feature requests, lower total repair cost, or superiority to frontier coding systems. Compare identical tasks, models, repositories, checks and success criteria before making those claims.
