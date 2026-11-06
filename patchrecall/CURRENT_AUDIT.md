# Current implementation audit

Update, 29 October 2026: automatic repository summaries, static connection analysis, commit-cached understanding, phased task packets, explicit preferences and disclosure enforcement are now implemented. Greptile is optional; coding-model review is the default. See [SMART_CONTEXT.md](SMART_CONTEXT.md) for the current behavior and limits. The earlier findings below remain a historical audit. The updated suite passed 95 tests, typecheck and production build. An additional focused workflow check passed after changing the default review mode. Live Antigravity analysis completed for a public QA repository and the connected project; these checks establish overview generation, not general coding quality.

Audited 28 October 2026 against baseline `338a4b6`. This audit covers persistent project context, retrieval, validation evidence, repository overview, issue discovery and the corresponding UI. It does not certify every repository, provider or hosted service as working.

## Findings and completed changes

| Priority | Finding at baseline | Implemented behavior |
| --- | --- | --- |
| P1 | Durable journal existed, but coding recall required Graphiti availability. | SQLite full-text memory is the default. Context, accepted lessons, checked outcomes, diagnostic history and command evidence persist locally. Graph synchronization is optional and queued. Local-only operation skips recurring graph work and historical state rewrites. |
| P1 | README and manifest text could come from the working tree while the overview reported a HEAD SHA. Nested packages were poorly represented. | Overview and context share a committed snapshot reader. Languages, nested package manifests, structure, configured checks and source commit are shown. Dirty checkout state is labelled. |
| P1 | No first-class local search across retained context and test evidence. | Project-scoped, ranked, paginated full-text queries with provenance, category filters, pinning and persistent removal. Accepted lessons can be edited. Diagnostics are excluded from normal knowledge recall. |
| P1 | Run state retained the latest candidate checks but earlier attempts were difficult to access. | Every newly recorded baseline/candidate attempt enters a separate test table and searchable evidence document. Existing earlier candidate JSON artifacts import idempotently on startup. Tests UI provides result filters, output and run links. |
| P1 | No open-issue service. | GitHub REST open issues, excluding pull requests, combined with labelled local findings. Easy/medium/hard ordering, source filters, pagination, explicit estimation reasons and a task-composer action. |
| P2 | Failed external operations could look like an empty issue list or successful graph deletion. | Issue outages explicitly report unavailable/stale data. Local deletion reports its scope; it does not claim external copies were erased. Timeline honors project-scoped tombstones. |
| P2 | Large payloads polled repeatedly while runs were active. | Background state polling uses the lightweight endpoint. Detailed evidence loads for the selected Workbench run. Request cancellation prevents obsolete project/query responses from winning. |
| P2 | Process exit saved state before waiting for active workflow cleanup. | Shutdown stops admission, aborts active work, waits within the existing deadline and saves state. |
| P2 | Initial full-text join plan repeated matching work for each scoped document. | FTS drives the join before document filtering. The larger benchmark exposed and verified this correction. |

## Data and retrieval design

The problem is durable, inspectable recall for a single-user local coding workspace. Inputs are committed repository files, task outcomes, explicit accepted lessons, configured check results and review findings. No model training or embedding service is required for the baseline.

`memory.sqlite` lives under the active data directory. Transactions protect document and check writes; SQLite WAL supports durable local storage. The fsynced JSON journal remains a separate record of important outcomes and optional graph synchronization. Run artifacts retain original bounded executor output. Back up the complete data directory while the app is stopped, including SQLite sidecar files if present.

Context selection prioritizes README, package manifests, documentation and entry files, then other supported source files. At most 400 files and 12,000 characters per file are indexed for each HEAD. Environment files, credential-like files, private-key files, generated trees and binary content are excluded. Known configured secrets are redacted. This is a bounded repository snapshot, not an exhaustive semantic understanding of all source.

Search uses Unicode word/prefix matching, OR-combined query tokens and BM25 ranking with title weighting. Pins take precedence. Normal task recall includes committed context, explicitly accepted lessons and candidates whose reviewed commit matches the candidate and whose configured checks passed with no findings. Test output and unverified diagnostics require their own view. Each result records its source, project, run where applicable, and commit. This is lexical retrieval; semantic quality has not been established by the latency benchmark.

New validation attempts are indexed when their artifacts are saved. Historical import can recover only evidence still present in run state or valid candidate-check artifact files. It cannot recreate tests that were never recorded or artifacts that were deleted. Saved command results do not imply the current checkout passes, complete test coverage, or a verified root cause.

## Issue discovery

GitHub issues use the configured source URL or supported GitHub origin. Public repositories use unauthenticated REST access; private repositories need a locally configured issue-read token. Successful results cache for 60 seconds, failures back off for 30 seconds, and requests share in-flight work. A refresh has a 12-second bound and a 2,000 API-entry cap; partial results are labelled. Pull requests are filtered out. Cached data survives restart; an outage retains its unavailable/stale state instead of claiming zero open issues.

Difficulty follows explicit beginner/easy/high-complexity labels where found. Otherwise title-based rules estimate scope and explain that investigation is still required. This is triage, not a measured engineering-effort prediction. Local check failures are historical evidence; source annotations are recorded tasks rather than independently verified bugs. Annotation scanning covers only inspected files. An arbitrary repository can contain additional defects that neither tests nor these sources reveal.

## Verification

- **81 automated tests passed**, including real temporary Git repositories, worktrees, subprocess adapters and local HTTP endpoints with deterministic model/review stand-ins.
- Production build and TypeScript checking passed.
- New coverage: persistence across reopened databases; project isolation; Unicode and adversarial query syntax; edits, pins and durable removals; pagination; diagnostic separation; every-attempt check history; stale-review classification; original-checkout advancement during a task; committed context versus dirty README; nested package detection; HEAD refresh; historical import; issue pagination, PR exclusion, cache persistence and outage backoff.
- Browser exercised the actual production server against an isolated synthetic QA repository: overview, issue filters and task composition, test filters, memory search/edit/pin/remove and persisted removal. No intercepted fixture API routes were used for this audit.
- Desktop 1440px and mobile 390px screenshots inspected together. New views had no horizontal document overflow. Controls use native buttons/disclosures, explicit filter state and labelled fields. This is focused browser validation, not a full WCAG certification or every-device test.
- Synthetic benchmark: **5,000 documents across five projects, 60 queries**. Initial plan median **1,816.34 ms**, p95 **2,634.51 ms**. Corrected plan median **18.88 ms**, p95 **50.19 ms**, maximum **54.95 ms**; initial insertion **1,944 ms**. Timings include database open/query/close on this machine, use a warm cache, and exclude Git snapshot refresh, HTTP and UI. These measurements are not a universal performance guarantee.

## Deployment and remaining limits

1. Node.js 24+, Git, writable local storage and the selected coding/review toolchain are required. The server remains bound to loopback for a trusted single user. It is not deployed as a public multi-user service.
2. A live paid coding/review workflow and authenticated private GitHub access were not exercised in this audit. Provider access, quotas, Greptile repository permission and CLI authentication must be verified with the intended accounts. Antigravity installation alone does not prove authentication.
3. Optional Graphiti sync was tested with deterministic outage/replay adapters, not live graph writes. Task recall uses the local index. Existing external graph copies can retain older versions of edited or locally removed lessons; local controls explicitly disclose that boundary.
4. Repository context is bounded and package-level structure currently extracts Node manifests. Other supported language files and manifests are searchable, but complete architecture reconstruction and dependency/call graphs are not implemented. Large repositories may need a future incremental index/worker after a representative workload demonstrates benefit.
5. The local credential file is private application data, not OS-keychain encryption. The local database, journal and artifacts also contain code and task evidence. Disk corruption, deletion and unavailable storage require operational backups; no database can promise persistence through loss of its storage medium.
6. Retrieval relevance is a baseline with provenance and category safeguards. A future semantic layer should be evaluated against representative tasks for recall precision, unsupported-context rate, latency and cost before replacing this baseline. No claim of globally optimal retrieval or improved coding accuracy is made from fixture tests.

Implementation entry points: `server/local-memory.ts`, `server/repository-context.ts`, `server/project-overview.ts`, `server/project-issues.ts`, `server/workflow.ts`, `server/api.ts`, `src/components/project-insights.tsx`, and `src/components/memory-explorer.tsx`.

Reference contracts: [Node.js SQLite](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html), [GitHub Issues REST API](https://docs.github.com/en/rest/issues/issues).
