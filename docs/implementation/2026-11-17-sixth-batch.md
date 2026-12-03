# Sixth implementation batch: durable scheduling, leases and delivery

Date: 17 November 2026, IST. Package **3.2 is complete for local foundation qualification**. The frozen candidate passed **204 fresh tests**: 83 actual PostgreSQL/HTTP tests and 121 protocol/authentication/worker tests, with no failures, skips, cancellations or TODOs. Another **668 unchanged standalone tests retain their prior source-compatible evidence**, giving 872 passing tests across explicitly recorded revisions. Typecheck and production build passed. No paid commitments were made and Ollama remained off. P3 continues with 3.3.

## Delivered behavior

Admission now seals an operator-owned P2 execution template against the authenticated draft, with new attempt/reservation identities and bounded deadlines. Clients submit only a run, expected revision, idempotency key, execution mode and optional deadline; they cannot provide commands, grants, settings, source identities or credentials. A job, quota counters, reservation and one outbox intent commit atomically. Duplicate submission returns the original job; conflicting reuse rejects. An admitted task cannot be edited.

The current admission policy remains local/Ollama, zero cost, no secret references or input artifacts, and at most two attempts. Registering a template does not start a model or repository executor. There is no cloud or paid fallback, default repair handler, customer database credential or public worker endpoint.

Migration 002 adds settings, tenant quotas, registered workers/templates, jobs, attempts, reservations, accepted events and the outbox. Migration 001 remains byte-identical, SHA-256 `9904ec28b3c367865e6f5f5097eec7ebeb988fd72cc8c0abed68e00fa1e79764`. Migrations serialize and independently check their history. Restricted API, NOLOGIN control and worker roles separate customer requests from trusted dispatch writes. The control role's temporary schema-create privilege is revoked after constructing its guarded functions. Raw API SQL cannot forge template authority, admission grants, queue state, reservations or delivery.

Dispatch reserves capacity before assigning a lease, uses increasing fences, and reduces full P2 events/evidence rather than accepting an unguarded completion status. Defaults are 15-second heartbeats, 90-second leases, global pending 32/active 2, tenant pending 8/active 1 and worker active 1. Pending counters include all unsettled work. Compatible assignment rotates tenants and uses bounded keyset pages, so unsupported work beyond the first 100 candidates cannot hide a compatible tenant.

Every active mutation checks current identity/session/membership/template and registered runtime/protocol. Expired workers cannot renew or finalize. Active cancellation stops further execution acceptance and holds capacity until confirmed stop. Lease loss enters reconciliation; it never blindly retries an uncertain edit. An explicit trusted retry requires the current revision, confirmed process exit, reviewed safe effects, remaining attempt allowance and the original live deadline. A sweep between retry authorization and claim ignores the stopped previous lease while still checking current authority/deadline.

`DurableWorker` requires a registered executor and verified stop adapter. Stop during claim or started-event acceptance cannot launch a new executor. Synchronous cleanup throws and asynchronous cleanup failures retain capacity. Owned-process exit is awaited before releasing a stopped reservation. Missing or unsupported handlers cannot claim work. Outbox messages have stable identities and bounded delivery leases; a lost acknowledgement permits redelivery without another logical attempt. Consumers must deduplicate: delivery is at least once.

The API exposes scoped job submission/list/read, ordered bounded event history and CAS cancellation. Reads and exports omit authority, admission session identity, lease credentials and recursively removed private artifact keys. Job lifecycle and verification verdict remain separate. Active HTTP cancellation is exercised through real requests and SQL, including held capacity until stop acknowledgement.

## Frozen source and actual checks

Starting source matched fifth-batch revision 3: **816 source files and 17 documents**, zero drift. HEAD remains `fe2f2dc64d248d6f0a74c4155817f86cf40e351b`; the index and existing history are preserved. Candidate revision **1** contains **833 files**, manifest SHA-256 `346dac504da3350ba898163ec61e80d5a9eaf0dbc00c6ff9c20d2bd657e2faf0`. No dependencies were changed. There are 17 new product/test files and 11 changed pre-batch files; all 805 other source files match the baseline.

| Check | Evidence |
| --- | --- |
| Clean root/app installation | Passed on frozen export |
| Serial native PostgreSQL/HTTP | **83/83 passed** |
| Protocol/authentication/startup/lease/SDK/projection | **121/121 passed** |
| Prior standalone compatibility | **668 passed historically**; dependency/source compatibility checked, original provenance retained |
| Typecheck | Passed |
| Production build | Passed on retry; initial advisory stop retained |
| Source/export/baseline preservation | Zero drift; HEAD/index and **821 protected files** preserved |
| Changed/new source whitespace | 28 files passed after correcting audit-tool exit-status handling |
| Service shutdown | No Ollama process/11434 listener or owned PostgreSQL process remained |

The native suites used actual PostgreSQL 18.6 on disposable SCRAM-authenticated loopback clusters with 16 MiB shared buffers, 1 MiB work memory and 24 connections, closed serially. They cover unrelated and same-account/different-workspace isolation, independent tenant/global quotas, one-winner admission/edit races, migration replay/checksum/rollback, raw SQL authority forgery, queue/pool reopen, fair assignment across a 101-job unsupported front, changed worker registration, deadline expiry before claim commit, replay/gaps/fences, expired-attempt reconciliation and bounded retry, outbox redelivery, API cancellation and current membership/session revocation.

Termination tests killed an actual disposable dispatcher process during edit and separately observed a native owned Node tool exit before releasing its reservation. Failed registered stop retained capacity until independent reconciliation. Those fixture processes performed no model inference or customer repository work; they qualify dispatch/process ownership, not hostile-code isolation or model execution.

The compatibility check hashes every source file and computes TypeScript literal import/export/require dependency closures for the old ordinary tests. Only protocol-contract and hosted-startup tests depend on changed implementation; those are rerun, together with all authentication fixtures. The 668 carried tests retain their fifth-batch revision-1 provenance and prior evidence chain. This is a checked source-compatibility result, not a claim that those historical tests executed again. Fresh SQL/HTTP, affected ordinary tests, SDK tests, typecheck and build all use the final revision-1 export.

Next.js rewrote its generated TypeScript references during build. The generated bytes are retained separately and frozen references restored before hash verification. The first whitespace audit incorrectly treated `git diff --no-index`'s normal difference exit status as failure; its failed log remains. The corrected checker also requires empty diagnostic output and does not modify source.

## Security observation and remaining qualification

The first build compiled and completed TypeScript/static generation, then stopped on a newly reported dependency advisory. Retrying the unchanged command completed the build. A separate `npm audit --omit=dev --json` confirmed one **moderate** production advisory in Next.js 16.4.2: [GHSA-mfr8-8qww-v76h](https://github.com/advisories/GHSA-mfr8-8qww-v76h), root-parameter disclosure involving `use cache` through `unstable_cache`, affected 16.3.0–16.4.4. The audit reports Next.js 16.4.6 as a non-major fix. The advisory check is not a successful security scan, and a successful build does not clear the finding. Apply and verify that patch during the next package before release; the dependency snapshot is unchanged in this batch. Existing development-dependency observations remain in earlier reports.

The API and dispatcher database credentials belong only to trusted service processes. The worker role can write cross-tenant dispatch authority by design; no executor/runner receives that credential. RLS still trusts verified API principal settings, as documented in 3.1. Registration/template enrollment and reconciliation are operator operations, with no public credential or administration route.

No managed auth/KMS/object provider, hosted deployment, TLS proxy, paid model, Docker service or customer runner was provisioned. Historical artifact metadata cannot establish confirmed bytes; signed storage and scoped secret lifecycle are 3.3. Current customer-local enrollment/transport is 4.1; real repository/model execution through that transport, sandbox isolation, production load/restore and broad model quality remain future gates. No UI source changed; prior browser evidence is retained without relabelling it as a new run.

For rollback, stop hosted admission/workers and restore compatible source without dropping ledger/history. A failed migration rolls back; an applied history mismatch fails closed. Held reservations need observed process exit and effect reconciliation, not a counter reset. Standalone source, settings and outcome history remain available.

Evidence: `integration-audit/saas-2026-11-17-sixth-batch/verification-summary.json`, exact command/log checks, source manifest/compatibility/preservation records, retained advisory/failed logs and service-shutdown verification. Next: **3.3 scoped secrets and confirmed artifact bytes**, with explicitly injected local test providers and deferred production provider qualification under the US$0 cap.
