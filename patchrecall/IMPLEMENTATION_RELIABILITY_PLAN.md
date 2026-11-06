# Implementation reliability and pipeline visibility plan

Status: steps one through three are implemented. Step two adds validated phase ledgers, bounded format correction, explicit no-change outcomes, per-attempt receipts and truthful validation/review states. Step three adds coalesced saves, append-only event evidence, paged reads, serial polling, reconnection backoff and revision-aware snapshots. Pipeline presentation and live performance benchmarking remain separate work.

The subsequently requested items 5 (persistence/polling pressure) and 6 (measurement) are implemented as an extension of step three. Save bursts share a single drain with a dirty flag; critical phase transitions, terminal outcomes and shutdown flush through it. Browser polling is serial with a ten-second deadline, bounded backoff and separate connection health. Synchronous refresh failures are caught. Poll summaries exclude timing samples and truncate execution receipts; aggregate reporting loads only when requested.

New runs retain bounded, local timing aggregates for context selection, model requests, patch application, validation, review, external agent execution and persistence. Format corrections and autonomous fallbacks have separate counters. Phased execution currently permits no autonomous fallback. Run details expose timing tables; History has an on-demand performance report with median/p95 processing latency, verified candidates, user-finished/no-change outcomes, correction counts and fallback frequency. GET /api/metrics supports optional projectId filtering. No prompts, credentials, source or model responses are stored in metrics.

Measurement limits: processing latency excludes time awaiting user decisions; nested categories overlap. External CLI internals cannot be separated into individual model calls. Historical runs are unmeasured, and restart-interrupted sessions are excluded from latency percentiles. Current-process persistence totals reset on restart; per-run aggregates persist. A flush finishes after its snapshot has been serialized, so its newest timing is durable in the next snapshot. No before/after live-provider speed improvement has been established by instrumentation alone.

The direct phase editor shares at most six selected targets and 18,000 source characters, with full-file hashes. It supplies the local context packet, validation ledger and earlier phase edit receipts. Existing files use exact, unique, non-overlapping replacements; explicitly selected new files use a null base hash. Responses are capped at 32,000 characters. Invalid JSON/schema gets one correction against the same source; provider failures, unsafe paths, stale source and transaction failures stop without an autonomous fallback. Runtime write failures restore original files where possible and preserve recovery copies if concurrent changes prevent rollback. This is an application-level transaction with rollback, not a crash-atomic filesystem transaction.

Verification semantics: applied means edits were written, not that requirements were proven. Verified means configured candidate checks and bounded review passed for the recorded commit. Acceptance criteria are supplied to selected-model review; these are not exhaustive behavioral proof. Explicit no-change judgments retain their own evidence and do not claim a reviewed code repair. Interrupted runs are blocked with preserved candidate/evidence; there is no automatic job restart.

Persistence snapshots retain 120 recent events; complete new streaming evidence is appended to run-local events.jsonl files and fetched in bounded pages. History polls return 50 compact runs with an older-history endpoint. Save errors are retained in a separate health state and background retries are bounded. Browser refreshes are single-flight with a ten-second deadline and bounded reconnect backoff. Action errors are not cleared by a successful background poll. Historical evidence already absent before this change cannot be reconstructed.

## Goals

- Execute repository changes with accurate, recoverable phase progress.
- Keep the local UI responsive and distinguish connectivity failures from task failures.
- Show both implemented pipelines clearly: repository understanding and feature implementation.
- Preserve existing providers, local memory, candidate identity and disclosure controls.
- Measure latency instead of promising a fixed implementation time for arbitrary tasks.

## 1. Protect the phase execution boundary

- Use one shared source-selection and patch-validation implementation for phased and scoped edits.
- Restrict reads and writes to approved repository-relative paths, including phase-specific file permissions.
- Deny credentials, application internals and Git metadata; resolve symlinks and parent directories before access.
- Validate every proposed change before writing; stage changes transactionally or restore the prior tree on failure.
- Bound total input, total output, file count and individual file size. Treat oversized work as an explicit split request.
- Keep cancellation terminal and avoid launching a fallback after cancellation.
- Require explicit permission policies for every CLI invocation, including text-analysis calls.

Acceptance: future regression checks establish that unsafe paths, symlinks, partial responses and cancellation cannot escape the candidate boundary or leave an unreported partial patch.

## 2. Make phase execution truthful and recoverable

- Generate a schema-validated phase ledger with stable IDs, dependencies, acceptance criteria and permitted files.
- Retain a conservative Markdown compatibility parser for older plans.
- Track each attempt separately: pending, building, applied, validating, verified, failed, cancelled and no-change-needed.
- Accept an explicit justified no-change response without automatically launching a coding agent.
- Record direct-model execution and CLI fallback as separate visible operations, including elapsed time and fallback reason.
- Give a phase its relevant context packet, prior phase outcomes and validation feedback.
- Check phase acceptance criteria before presenting it as verified; run final repository validation and review afterward.
- Preserve unresolved phase status after failures, retries and restarts. Never declare all phases complete when some failed or were skipped.

Acceptance: future checks cover parser variation, empty patches, fallback failure, repair attempts, restart recovery and accurate final status. Existing saved runs remain readable.

## 3. Bound persistence and restore network visibility

- Coalesce event persistence behind one in-flight save and a dirty flag; catch and surface save failures.
- Flush pending events at phase transitions, terminal outcomes and graceful shutdown.
- Retain detailed events in an append-only run log with a compact state snapshot.
- Bound polling response size independently of total run history; paginate history and fetch details only when needed.
- Use one non-overlapping refresh cycle with request timeouts and bounded reconnect backoff.
- Keep summary and detail snapshots revision-aware so stale detail cannot overwrite newer progress.
- Separate connection health, task errors and user-action errors. Clear only the error that actually recovered.
- Expose last successful connection, reconnecting state and retained evidence when offline.
- Capture process exit reasons, save failures and request timings to diagnose future disconnects.

Acceptance: later fault-injection checks cover failed saves, slow disks, connection loss/recovery, out-of-order responses and process restart without starting duplicate jobs.

## 4. Showcase the two pipelines without adding clutter

Preserve Plex Sans/Mono, paper surfaces, charcoal navigation and the restrained green accent.

### Repository understanding

Show `Read → Map → Explore → Store → Retrieve` near the repository overview. Include model identity, source commit, eligible reading coverage, current file, exclusions, unresolved questions and local memory provenance. Distinguish an overview being ready from deeper exploration being complete. Expand technical receipts on demand.

### Feature implementation

Show `Prepare → Diagnose → Recall → Plan → Build → Validate → Review → Remember` near task progress. Nest implementation subphases within Build, with current action, elapsed time, file scope and separate applied/verified states. Identify the actual coding and review providers; preserve Greptile as optional. Connect each task's context receipt to the repository-understanding pipeline.

Use compact step rows and disclosures rather than additional dashboards of repeated cards. Show a failed phase as failed in the plan, Build view and sidebar. Keep one primary task action visible.

Do not advertise a separate read-only question pipeline until it has a wired route, enforced policy, persisted answers and source citations.

Acceptance: later desktop/mobile review confirms both flows are understandable, keyboard accessible and free from contradictory statuses or provider labels.

## 5. Verify and measure after implementation is authorized

- Add targeted regression checks for the boundaries and lifecycle states above.
- Reuse a controlled fixture for deterministic phase and network-failure cases.
- Exercise one live model-backed repository change separately from fixture tests.
- Record time spent selecting context, waiting on the provider, applying files, persisting events, validating and reviewing.
- Report actual configured check results and candidate/review commit identities; distinguish those from visual acceptance or model correctness.
- Compare latency distributions and fallback frequency before setting a performance target.
- Document deployment/restart steps and retained evidence without automatic merge or push.

Completion means reliable execution, truthful progress, explicit pipeline visibility and evidence-backed performance—not a universal guarantee that every requested feature is correct or instantaneous.
