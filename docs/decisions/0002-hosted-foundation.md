# ADR 0002: Managed hosted foundation and durable queue

Date: 2026-11-16. Revision: 2. Status: hosted providers deferred by the confirmed US$0 cap; local adapters remain the implementation default.

**Owner:** Codex implements and measures; maintainer/user approves provider contracts, accounts and actual spending.

**Default now:** use the existing local Store, filesystem artifacts, local execution adapters and filesystem-local credential resolver on existing hardware. The OS credential vault is a future enrolled-runner requirement, not delivered functionality. Continue vendor-independent ports/contracts without a recurring paid service. Saved settings are unchanged by this record.

**Deferred hosted candidates:** Supabase Auth/PostgreSQL/private Storage, pg-boss, Render API/worker and AWS KMS. These are research choices for a later funded feasibility stage, not current operating commitments. A future hosted entry point must have authentication from its first exposed route. Free hosted tiers do not establish durable production operation and are not provisioned here.

If later funded and qualified, one identity/data/artifact provider and a transactional database queue reduce integrations but correlate outages/recovery. Keep domain ports and exports independent of that choice. The following contracts/fallbacks apply only to the deferred hosted stage.

| Concern | Required implementation contract | Failure alternative |
| --- | --- | --- |
| Auth | Server-verified identity, current workspace membership and session checks for sensitive delivery; never authorize from client session data | Another qualified managed OIDC provider; no custom password system |
| PostgreSQL | Explicit tenant keys, tenant-aware foreign keys/joins, migrations, row policies as defense in depth, version checks and transactions | Another managed PostgreSQL service that passes the same isolation/restore tests |
| Queue | Application ledger authoritative; durable intent and fencing token; transactionally enqueue via pg-boss database adapter or verified outbox | PostgreSQL outbox/worker adapter; add an external broker only for measured need |
| Storage | Private objects, application-verified SHA-256, immutable evidence manifests, scoped signed operations and independent byte backups | Native AWS S3 or another qualified S3 provider with verified versioning/recovery |
| Secrets | Tenant-bound envelope context; short-lived resolution in trusted gateway/publisher; redact values | Another managed KMS; cloud secret routes disabled until qualified |
| Service/worker | Reproducible images, health/readiness, graceful shutdown, durable worker leases | Equivalent managed regional service/worker hosting after load and cost review |

Supabase identity signature/expiry checks are useful but do not alone detect a revoked, unexpired session; sensitive operations need a current-session/user check and current membership. [Server client](https://supabase.com/docs/guides/auth/server-side/creating-a-client), [session limitations](https://supabase.com/docs/guides/auth/server-side/advanced-guide).

For pg-boss, qualify the pinned release, PostgreSQL version and actual connection mode. Current requirements are Node 22.12+ and PostgreSQL 13+. Its database adapter supports enqueue operations in an existing transaction; prove rollback and duplicate/retry behavior instead of inferring exactly-once external effects. Use direct connections when reachable, otherwise a qualified session pooler; do not assume transaction pooling preserves session/LISTEN behavior. [Requirements](https://github.com/timgit/pg-boss), [adapters](https://pgboss.io/api/adapters), [connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres).

Supabase Storage does not implement S3 versioning/Object Lock and several native checksum/SSE-KMS headers. Generated S3 server keys bypass RLS and must never reach customer runners or untrusted sandboxes. Prefixes do not authorize access. Verify bytes in the adapter and provide only narrowly scoped signed operations. Database backups omit stored file bytes, so backups must independently cover them. [Compatibility](https://supabase.com/docs/guides/storage/s3/compatibility), [credentials](https://supabase.com/docs/guides/storage/s3/authentication), [backups](https://supabase.com/docs/guides/platform/backups).

**Qualification gates:** before hosted adoption, a changed funded budget plus pinned dependencies, transactional enqueue rollback, fencing/deduplication, tenant isolation, revocation, KMS context/redaction, scoped downloads, checksums and full restore. Quote and measure the exact service/worker before any purchase. Under the current cap, defer all provisioning and paid adapters; continue local implementation.
