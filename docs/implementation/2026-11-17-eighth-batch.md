# Eighth implementation batch: publication authority and recovery

Date: 17 November 2026 (IST). Package: **3.4**, covering S07 and the hosted D03/D04 foundation. **Local foundation qualification is complete.** Live GitHub App authentication, external forks, networked runners and production delivery remain unqualified and disabled.

The service now prepares and approves an immutable P2 candidate, refreshes scoped repository permissions, verifies signed fixture webhooks and publishes exact Git objects through a trusted local transport. A combined native test joined authenticated HTTP, PostgreSQL approval, independently confirmed artifact bytes, an actual bare-Git push and one fixture draft. No real model or GitHub operation occurred. The existing standalone publication identity, UI, credentials and history were preserved.

## Implementation

The [publication module](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/hosted/publication/README.md) contains explicit operator installation/repository bindings, a local-fixture authorization provider, strict permission snapshots and a separate `automatecli_publisher` service role. Private/fork qualification flags do not grant universal repository access. Both upstream and head identities must be selected; the qualified publisher refuses third-party forks and differing upstream/head repositories.

Permission refresh checks installation and grant revisions under the publication lock. Authoritative permission reduction or a protected publication head durably revokes the grant; transient provider failures remain unavailable. Webhook verification authenticates one bounded SHA-256 HMAC over raw bytes before canonical UTF-8/JSON parsing. Delivery ID, body digest and event identity deduplicate atomically with scoped revocation and audit writes. A closed webhook service wipes its copied key and refuses further calls.

Immutable global installation/repository tombstones cover removal even before an operator binding exists. A stale snapshot, new grant ID or delayed refresh cannot restore a removed repository. This local path requires a newly verified installation ID; a live authoritative regrant workflow remains a future qualification gate.

The ledger derives the approving account, target, candidate, evidence, policy, check plan and exact title/body. It independently resolves confirmed bytes and recomputes the historical P2 evidence verdict before preparation, approval and outward actions. Passing artifact records to `validateExecutionApproval` alone was insufficient because that function does not inspect those records. Missing, mismatched or unavailable independent evidence now refuses approval. Completed execution evidence remains usable after its historical execution lease expires; publication has a separate lease and global monotonic fence.

Operations persist immutable intent before `push-intent`, `branch-confirmed`, `pr-intent`, `pr-confirmed` and `complete`. Current membership/session, grant, policy, base and head checks govern new effects. Concurrent claims and stale fences fail. A global target-lineage guard prevents another workspace, grant or approval from bypassing unresolved publication or a recorded draft hidden by a transient empty provider read.

The [trusted object source](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/hosted/publication/candidate.ts) checks actual commit/base/tree objects, full object integrity, declared path scope and required commit policy without reauthoring the commit. Changed symlink/submodule modes are refused. Confirmed artifact bytes and exact Git objects are separate capabilities; a diff cannot reconstruct a commit under its old approval. Execution provenance remains `customer-runner-reported` where applicable.

The [local Git transport](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/hosted/publication/git-transport.ts) accepts operator-owned bare stores and a target-bound verified capability. Native receive-pack uses an exact old-SHA lease; separate ancestry and receiver checks reject history replacement, including a remote head moved to an ancestor. Approved refs and object-store paths reject junction/symlink redirection. Operator-protected head refs refuse even a valid fast-forward candidate. Base movement detected after a raced push leaves the exact branch uncertain and prevents PR delivery.

Native Windows testing exposed that receive-pack did not inherit the parent's `-c core.hooksPath`. The receiver now receives explicit trusted hook/fsck/fast-forward settings through an operator-controlled command. Actual source pre-push and destination pre-receive canaries remained untouched. The publisher executes Git primitives, without repository setup, checks, hooks, commit authoring or a shared server `gh` account.

Unknown push/create/edit outcomes require reconciliation. A stored push intent with an absent old head cannot authorize another possibly concurrent push; an exact observed candidate head can be confirmed. Empty or conflicting PR observations never authorize another create. Exact open draft identity/head/text can be recorded complete under fresh current membership after the original approval/session expires, without an external write. Closed/merged PRs refuse updates; a reopened exact draft can receive a new approval.

The [hosted API](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/hosted/api.ts) exposes explicitly injected grant metadata/refresh, preparation, approval, operation status and revision-only reconciliation. It accepts no caller target, token, local path, approval record or observation. Default absence authenticates current workspace membership and returns 501. There is no public webhook, publisher worker, upload or push route.

## Validation and exact provenance

Final candidate revision **1** contains **873 source files**. Manifest SHA-256:

`eb99de5ca2f4c8768e1a19fc364e8ff370a02412a78222fcdfe1f0dc8e5fcaef`

All final checks ran from the clean exported candidate. The [checksum summary](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/integration-audit/saas-2026-11-17-eighth-batch/verification-summary.json) records commands, exit codes, exact source/log hashes and evidence hashes.

| Check | Result |
| --- | --- |
| Native PostgreSQL/HTTP suites | **135/135 passed**, none skipped or cancelled; eleven suites run serially |
| Protocol/auth/storage/SDK/egress/publication suites | **235/235 passed**, including 15 native Git cases and six grant/webhook cases |
| Fresh test total | **370/370 passed** |
| Unaffected historical tests | **668** retain original source-compatible evidence; they were not rerun here |
| Available test evidence across recorded revisions | **1,038 passing tests** |
| Clean root/app installation | Passed offline from the existing cache, with lifecycle scripts disabled |
| Frozen typecheck and production build | Passed |
| Production dependency audit | **Zero findings**; dependency locks unchanged, Next.js remains 16.4.6 |
| Existing production browser suites | All three passed at **1280/390 px** |
| Changed/new source whitespace | **25 files**, zero failures |
| Source/export/baseline and protected files | Exact hashes preserved; HEAD/index unchanged |
| Shutdown | Ollama, owned PostgreSQL, fixture listeners and owned Playwright processes absent |

The tests use native PostgreSQL 18.6 on existing Windows hardware, disposable SCRAM-authenticated loopback clusters with 16 MiB shared buffers, 1 MiB work memory and 24 connections. Synthetic check/model receipts remain labelled. The combined journey uses actual independently confirmed private disk bytes and actual native Git objects, with fixture PR callbacks. No provider/model call, purchase, provisioning or real repository publication was performed.

Compatibility verification computes literal TypeScript dependency closures and checks both dependency locks. All affected ordinary suites and prior fresh protocol/auth/storage suites reran. The 668 historical tests keep their earlier provenance. Next's generated `next-env.d.ts` is retained separately and the frozen reference restored. Earlier diagnostic checks and the Windows hook defect are not presented as final candidate passes.

Shutdown inspection also found no test listener on any of the three recorded browser ports and no owned audit Node/Playwright process. Other applications were not terminated. System free memory remained low at the final inspection; this report does not claim that all PC lag was resolved.

## Migration, rollback and remaining gates

[Migration 005](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/patchrecall/server/persistence/postgres/005_scoped_publication.sql) adds nine FORCE-RLS publication tables, a restricted publisher group and composite project/job/attempt/grant/approving-actor relationships. The API receives named metadata columns only. Startup verifies eighteen app-readable FORCE-RLS tables and refuses private publication/tombstone column grants, mixed private-service credentials and authority writes. Publisher logins cannot change account authority or immutable intent. **Migrations 001–004 retain their exact checksums.**

Rollout requires explicit private-provider injection and an operator migration connection. Disabling publication providers preserves the standalone entry point and existing hosted foundations. Keep the database, artifact bytes, source snapshots and migration ledger when rolling back; no destructive down migration, commit, reset or publication was performed.

Remaining gates are explicit:

- Real GitHub App/token authorization, author identity, private-repository scopes, unrelated-upstream forks, branch-rule discovery, webhook ingress and eventual consistency.
- Networked runner Git-object delivery and both actual runner-mode publication journeys; cloud admission remains disabled.
- Managed credentials, production TLS/deployment and database-plus-byte restore.
- Branch-only recovery after approval/session expiry needs an operator supersession/abort workflow with independently confirmed producer stop. This API cannot silently release that lineage or manufacture fresh approval.
- A live authoritative regrant workflow after repository removal, plus successful-artifact/publication retention and deletion.

[ADR 0004](C:/Users/dsaro/Documents/Codex/2026-10-15/project-what-overlaps-with-your-idea-2/docs/decisions/0004-github-publication-identity.md) now distinguishes this local foundation from the deferred live App/fork spike. **P3 remains in progress.** The next implementation package is **3.5 metering and budget enforcement**. The confirmed operating cap remains **US$0**, and Ollama is off.
