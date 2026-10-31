# Repository understanding and task context

## Engineering exploration loop

While the server runs, the selected model also works through eligible committed source/configuration/documentation, one unread segment at a time. Each 14,000-character segment receives engineering notes about responsibility, interfaces, dependencies, invariants, visible validation and unresolved questions. Notes are stored in the local full-text index with file and commit provenance and are available to normal task retrieval. They are interpretations, not checked facts or passing tests.

The queue persists through content-addressed notes and a project progress receipt. Restarting resumes unread segments; unchanged segments are reused across commits. Exploration yields between requests when a foreground task or summary job is active. It stops making model calls when eligible reading is covered, and resumes after committed source changes. Three consecutive failures pause automatic retries until Refresh analysis. Overview displays source-segment progress and current file. The worker runs inside the local app process, so the app must remain running.

Public/published source verification and local-only policies apply before inference. Scoped paths are respected; scoped account CLIs remain blocked from automatic source disclosure. Binary/data assets, secret-like files, generated files, files over 500,000 characters and files beyond the 400-file pass limit are omitted and counted. Reading coverage does not prove exhaustive semantic understanding or instant, accurate answers. Model calls consume the connected provider's capacity; completed segments are not repeatedly regenerated.

Connecting a public GitHub repository schedules an automatic overview with the selected coding model or authenticated CLI. The service verifies public visibility and publication of the exact HEAD before external analysis. Anonymous public-page evidence supplements rate-limited GitHub REST requests. Unknown/private/unpublished source stays local unless a loopback model is selected.

The complete readable root README is processed in 16,000-character segments. Static imports, exports, entry points and detected package relationships inform the structured overview. Architecture, connections, contribution starting points, test configuration and uncertainties appear under Workbench → Overview. Generated file citations must match inspected evidence. Results are cached by commit/model/connection/policy; unchanged source nodes and README notes are reused. Only an overview matching the task baseline enters its context packet.

Runs prepare a worktree, diagnose baseline checks, retrieve local context, plan implementation phases, implement, validate, review and remember. Every implementation attempt receives a bounded local packet with permitted context and the latest passing/failing command ledger. Historical evidence has commit/time provenance and does not establish current correctness. Plans, per-attempt packets and validation results persist locally and are inspectable in the UI.

Context & privacy stores explicit goals and working preferences. External sharing defaults off; no personality or sensitive traits are inferred. Memory has separate goal, preference, overview, test and diagnostic filters. Optional planning and Aider architect/editor models distribute work but do not guarantee privacy or prevent provider-side correlation.

| Policy | Enforcement |
| --- | --- |
| Local-only | Requires a loopback Ollama/compatible endpoint. Hosted coding/review and Graphiti synchronization are blocked. Trust in the local model server remains necessary. |
| Scoped external access | A text-only patch adapter receives approved files. Traversal, external symlinks and replacement of unshared existing files are rejected. Historical prose/raw logs stay local. Account CLIs are blocked because attachments cannot restrict filesystem access. |
| Public source | Requires verified public GitHub visibility. API models, account CLIs and optional hosted services are available. Automatic summaries also require a published HEAD. |

Scoped hosted Greptile review needs a separate opt-in because it can access more than task paths. Graph records must be public both when captured and when replayed. Coding-model review is the default: Greptile configuration is preserved and optional under Engines → Code review. Checks still run; no-findings review is not a correctness guarantee.

Limits: up to 400 prioritized source files, up to 64,000 parsed characters per source file, and root READMEs up to 500,000 characters. Task packets cap at 24,000 characters with up to 16 command details and aggregate counts. Scoped attachments cap at eight files/48,000 characters. Oversized tasks must be split. Static relationships do not establish complete runtime behavior. Retrieval is local lexical SQLite search, not fine-tuning. Provider latency/availability remain external dependencies.

Tests cover complete README processing, cached/incremental analysis, invented-path rejection, stale-summary exclusion, private/unpublished disclosure prevention, public-evidence fallback, scoped writes, bounded inputs, preference omission, validation-ledger inclusion, graph replay policy and integrated planning. Model fixtures establish workflow behavior; live provider checks are separate. The app remains a trusted single-user loopback service. Back up local state, SQLite, journal and artifacts together while stopped.

Idle background refresh checks registered repositories every 60 seconds while the app is running. Committed-source context is indexed locally (up to 400 selected files, 12,000 characters each). Unchanged commits reuse the local index and cached summary, rather than repeatedly spending model calls. This is bounded source coverage, not a claim of exhaustive semantic knowledge or instant answers.
