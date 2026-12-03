# Fifth implementation batch: identity, tenancy and transactional persistence

Date: 17 November 2026, IST. Package: **3.1 complete for local foundation qualification**. **806/806 tests passed**, with no failures, skips, cancellations or TODOs. New paid-service commitments: **US$0**. Ollama stayed off throughout this batch. P3 remains in progress; no hosted production qualification is implied.

The hosted metadata foundation now has a separate entry point, fresh server-side identity verification, current workspace membership, normalized PostgreSQL entity tables, tenant-aware foreign keys, forced row policies, restricted database roles and per-entity optimistic revisions. The standalone local entry point and Store are preserved.

## Delivered behavior

- `server/hosted/auth`: a provider-independent identity contract and RFC 7662 introspection adapter. Every request checks active identity, audience, expiry and a required session ID. HTTPS, fixed endpoints, bounded responses/timeouts and redirect refusal apply. Duplicate/invalid Bearer headers and client authority claims cannot authenticate. No identity cache or custom password system is used.
- `server/hosted/api.ts` and `index.ts`: an explicit route-policy table, exact-origin checks, bounded strict JSON input, protected diagnostics, project/draft-run metadata, literal search, metadata export, revision updates and atomic update batches. Every service call resolves current workspace membership inside a transaction. Responses are private/no-store and expose no private storage keys or signed URLs. Viewer writes are denied. The plain-HTTP listener is restricted to numeric loopback; an HTTPS origin cannot enable a public listener.
- `server/persistence/postgres`: separate account/tenant/workspace/membership/session/project/run/artifact/audit tables; composite ownership constraints; scoped, parameterized queries; transaction-local authority; expiry rechecks; authority-row locks that serialize revocation with admitted writes. Stale revisions reject instead of replacing shared state. Entity updates and their audit events commit or roll back together.
- Migration version 1 runs only through an explicit operator connection, serializes concurrent calls, records its SHA-256 and rejects incompatible history. The API refuses superuser/bypass/owner roles, broader authority-write grants and dangerous predefined roles, including server program/file access. Startup does not migrate.
- Operator enrollment and rollback instructions are in `patchrecall/server/hosted/README.md` and the persistence/auth READMEs. There is no public account/membership/session enrollment route and no automatic reactivation of revoked records.

Artifact metadata is scoped now. An owned download request returns 501; missing artifacts return 404 and unrelated membership returns 403. No object-byte provider or signed upload/download grant is enabled. Draft run metadata does not admit repairs or cause repository/model execution. These capabilities remain packages 3.2–3.3.

## Frozen source and validation

The starting snapshot matched fourth-batch candidate revision 4: **799 source files and 16 documents, zero drift**. HEAD remains `fe2f2dc64d248d6f0a74c4155817f86cf40e351b`. Final candidate revision **3** contains **816 files**, with manifest SHA-256 `c821c1602629080aff312a27b5a66bdcf465d9ce884c1f2fe98d2eeb6235d104`.

The only pre-batch product source files changed are `package.json` and `package-lock.json`; all 17 hosted/test files are additions. Existing dependency versions were preserved. Added pins are `pg@8.23.1`, `@types/pg@8.20.0` and test-only `embedded-postgres@18.6.0-beta.19`. The existing low-severity esbuild 0.27.7 development-server advisory was observed and retained; no automatic dependency audit fix was performed.

| Check | Frozen candidate result |
| --- | --- |
| Clean root/app dependency installation | Passed |
| PostgreSQL/HTTP integration | **28/28 passed**, no failures/skips/cancellations/TODO |
| Ordinary compatibility/authentication suite | **777/777 passed** at revision 1; exact source compatibility verified below |
| Public plaintext-listener refusal regression | **1/1 passed** at final revision 3 |
| Typecheck | Passed |
| Production Next.js build | Passed |
| Missing-configuration entry-point/migration refusal | Passed |
| Whitespace and source preservation | Passed; HEAD/index and **812 protected files** preserved |

The 777-test suite ran at revision 1. Revision 2 added the loopback-only startup guard, its README explanation and one regression. That regression passed, but typecheck/build exposed a missing `NODE_ENV` in its fixture; both failed logs are retained. Revision 3 only adds `NODE_ENV: "test"` to that fixture. **All 813 other revision-1 files, including every original ordinary test, standalone code, hosted API/auth/persistence and dependency lock, remain byte-identical.** The new startup regression, 28 SQL/HTTP tests, typecheck and production build passed at final revision 3. The checksum summary records the original revision-1 suite/install provenance rather than relabeling it as a revision-3 execution.

Next.js rewrote its generated TypeScript references from `.next/dev/types` to `.next/types` during build. That generated output is retained as evidence; the frozen references were restored after the final build/tests. No runtime implementation was changed by this restoration.

The SQL suites used actual **PostgreSQL 18.6 native Windows binaries**, not a database emulator or in-memory repository. PostgreSQL's installed directory contained no binaries, and Docker was stopped; neither installed services nor Docker Desktop were started. Each serial integration suite created a SCRAM-authenticated loopback cluster with 16 MiB shared buffers, 1 MiB work memory and 24 connections, then closed pools, stopped PostgreSQL and removed its checked temporary directory.

The HTTP suite sent real requests through a local introspection fixture and the restricted SQL login. It exercised every exposed route with missing identity and unrelated membership; identical entity IDs in different tenants; same-tenant/different-workspace ownership; read/list/search/export and artifact authorization; no-store responses; concurrent unrelated updates; one-winner CAS; batch/audit rollback; cancelled-run guards; viewer roles; strict authority rejection; request size bounds; external-session inactivity; database session expiry/revocation; and membership revocation after prior successful responses.

The persistence suite separately exercised RLS without an active scope, forged workspace/tenant settings with the real principal, composite foreign keys, unsafe database roles, authority-write/ownership grants, pooled context cleanup, migration replay/checksum drift, transaction-lifetime guards, revocation lock ordering and expiry rollback before commit. The ordinary suite includes 25 authentication tests with real local HTTP fixtures. No model inference or live managed identity provider was used.

No frontend files changed. Historical desktop/mobile browser evidence is retained; browser suites were not rerun for this backend-only change.

## Trust, deployment and recovery limits

RLS trusts identity settings supplied by the authenticated API. Independent SQL review proved that a restricted login cannot become the owner and cannot switch tenants while keeping its real principal, but raw trusted application SQL can replace its principal settings. This is the API credential boundary, not independent database authentication. Never deliver that credential to customers, runners or repository sandboxes. HTTP inputs are parameterized and cannot supply those identity settings.

The RFC 7662 adapter requires a managed provider with the documented session extension and actual revocation semantics. No Supabase/OIDC account, paid API, hosting, storage, sandbox or billing service was provisioned. Live provider revocation and hosted staging remain unqualified. The `dev:hosted` command uses development `tsx` and a plain-HTTP loopback listener. Production Node compilation, a TLS proxy and verified deployment access controls belong to 3.6; setting an HTTPS origin does not add encryption to the development socket.

Migration failure rolls back its DDL and ledger. For an applied migration, stop hosted admission and restore compatible application/migration code without dropping data. Restore a verified database backup before any schema downgrade that requires it. This batch does not claim production database/object restore, a recovery SLA, signed storage qualification or full customer export/deletion across external systems.

P0 decision inputs and the funded hosted feasibility gates remain open. P3 is in progress. Next package: **3.2 durable scheduling, leases and event delivery**, implemented and qualified locally before any customer runner exposure.

Evidence directory: `integration-audit/saas-2026-11-17-fifth-batch/`. `verification-summary.json` covers the candidate, installations, tests, build, source compatibility/preservation, report, plan and service shutdown. `service-shutdown.json` verifies no Ollama process/listening endpoint or owned PostgreSQL process remains. No new termination was needed.
