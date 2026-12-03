# Hosted publication qualification

This module qualifies the publication authority and recovery boundary with local
fixtures and provides a GitHub App adapter (`github-app.ts`) that is off by default.
A provider declares `local-fixture` or `github-app`; the latter is accepted only when
the publisher and grant service are constructed with `live: true`. There is still no
hosted publisher worker, provisioning flow, billed service or server-wide `gh` identity,
and environment credentials alone cannot enable publication.
Private repositories and third-party forks require explicit operator qualification
and both upstream/head repository IDs in the installation's selected repository
set. ADR 0004's live/private/fork gates remain deferred.

The restricted `automatecli_publisher` login is separate from the HTTP application,
execution dispatcher, secrets service and artifacts service. Nine publication
tables have forced row policies; the application receives only named metadata
columns. API responses project grants/operations explicitly and omit raw repository
snapshots, contribution files, identity sessions, immutable intents and worker leases.
Installation registration is operator-only. Each webhook service instance is
bound to one App's injected secret; cross-App dispatch needs a separate instance.
No credential or raw webhook body is persisted.

Preparation requires a completed eligible P2 candidate, exact scoped repository
grant, current committed contribution rules and the user's exact title/body. The
server constructs target/approval records. It resolves confirmed artifact bytes
independently and recomputes the historical evidence verdict before preparation,
approval and every outward action. Historical execution leases may expire;
publication has its own short lease and global monotonic fence. Publisher Git
verification still checks the exact candidate/base/tree in an operator-registered
trusted bare object store. A local `operator-local-base` registration binds the
base store to the tenant, workspace, project, repository and grant. Supply a
trusted reader for confirmed artifacts and seed a private operator-owned bare
store with the approved base. The installed runner's versioned evidence and
confirmed text patch can then supply the exact candidate automatically.

The publisher hashes the transferred bytes, reconstructs the canonical
single-parent commit and applies the patch to the approved base in a temporary
index and object store. It checks both the approved tree and file scope before
adding the exact Git objects to the registered store. The imported objects carry
the original checked SHA and no import ref is created. The existing
`operator-local-bare` registration still supports preloaded objects and their
original historical evidence. Operator-controlled stores require lifecycle
cleanup as part of retention qualification.

A follow-up can be checked against the confirmed open draft's head commit. In
that case the approval binds the execution base to that head and keeps the
upstream base SHA as a separate publication fence. The push still has to
fast-forward the inspected head, and the existing draft ID stays bound to the
operation.

`POST /hosted/v1/workspaces/{workspaceId}/publications/{operationId}/feedback`
accepts an empty JSON body and current workspace writer authority. The injected
provider must return a complete review snapshot for the installation,
repository, draft number and exact head. The service rechecks the grant and
draft after the read. Comments from other revisions, resolved threads, bots and
comments without a verified commit remain visible for inspection. The runner
offers comments bound to the current head for follow-up staging. Feedback is
returned without storing comment bodies in the publication ledger.

The operation persists before external effects, then records `push-intent`,
`branch-confirmed`, `pr-intent`, `pr-confirmed`, and `complete`. Concurrent claims,
stale stages, stale fences, changed membership/session, grant expiry/revocation,
base/target/policy changes and a second approval for an unresolved target refuse.
The provider is refreshed before each outward action; an authoritative permission
reduction or an explicitly protected publication head revokes the grant durably.
Protection is an authoritative fixture/operator input; live GitHub branch-rule
discovery remains unqualified. Refresh CAS checks both installation and grant
revisions, preventing delayed responses from undoing a webhook revocation.

Expired publication claims and uncertain push/PR results require reconciliation.
No existing `pr-intent` grants permission to repeat create/edit. Empty or conflicting
PR observations remain uncertain. Public reconciliation accepts only the expected
revision, obtains trusted observations itself and performs no external write. An
exact confirmed open draft with approved identity/head/text can be recorded complete
under a fresh current member even after the original approval/session expires.
Branch-only recovery still requires the original approval/session to be current
before any later outward action. Superseding or aborting an expired branch-only
approval needs a future operator workflow with independently confirmed producer
stop; the current API does not silently release that lineage or manufacture approval.

Webhooks authenticate one bounded canonical HMAC signature over raw bytes before
UTF-8/JSON parsing. Delivery UUID, payload digest and event identity deduplicate in
the same transaction as removal/suspension/revocation and audit records. Add/restore
events cannot reactivate revoked grants. Global immutable per-installation/repository
tombstones also cover removal delivered before any workspace binding. Registration,
current grants and refreshed snapshots check those tombstones. A new grant ID or
stale provider snapshot cannot restore the repository; this local qualification
requires a newly verified installation ID. A live authoritative regrant workflow
remains unqualified. Closing a service wipes its secret and refuses later calls.

Validation uses native disposable PostgreSQL, private local artifact bytes, pure
grant/webhook tests, and local Git/pull fixtures. It establishes no claim about live
GitHub permissions, webhook ingress, external-fork behavior or production isolation.
