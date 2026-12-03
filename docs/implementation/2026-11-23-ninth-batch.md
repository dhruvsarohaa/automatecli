# Ninth implementation batch

23 November 2026 (IST). The owner reaffirmed the **₹0 operating cap**. This batch covers package 3.5's local metering foundation and part of package 3.6.

## Budget and usage

Migration 006 reserves a job's spending ceiling in the admission transaction. It backfills reservations for previously admitted zero-cost jobs. It preserves migration files 001–005. Global paid starts default to paused with a zero cap, and a tenant without a cap has no paid allowance. The current hosted API still accepts local, zero-cost execution templates only.

A separately authorized internal meter records model, compute and storage operations under the exact job lease. A duplicate start cannot dispatch a second operation. Reported receipts settle once. Unknown outcomes retain their maximum hold across confirmed job cancellation until a trusted, independently supported settlement arrives. Provider overruns preserve actual cost and pause future paid starts. Native hosted model transport requires a meter and retains reported usage even when the completion itself fails validation. Account CLI subscriptions remain outside token billing.

Native PostgreSQL integration exercised positive-cost amounts using synthetic rows inside the test database. The API's restriction and the live zero-spend defaults were both retained. Compute and storage quantities used synthetic receipts. Live provider accounting, tariffs and managed compute/storage adapters remain open.

## Staging and operations

The hosted build produces independent API, migration and maintenance entry points. The migration command verifies existing checksums and applies pending migrations through a separate operator connection. The API refuses a public plaintext listener and checks current schema protection at startup. Health probes expose only listener and database readiness. Maintenance uses the restricted dispatcher login and moves expired assignments into reconciliation without starting a job. Runtime telemetry emits status, duration and transition counts without request content or account identifiers.

The cold restore drill stops a disposable PostgreSQL cluster, copies its data and the private byte store into new directories, and starts PostgreSQL from the copy. It verifies migration checksums, downloads a confirmed artifact through the restored service and checks the bytes, and confirms the other tenant is still denied. The drill uses a quiesced local filesystem store. Managed backup scheduling, restore objectives and deletion replay remain open.

The hosted container recipe requires a digest-pinned Node base. Docker Desktop's Linux engine was unavailable on this machine, so image execution is unverified. No external staging service, identity account, model, object provider, repository operation or paid resource was used. TLS ingress and external alert delivery remain open.

## Evidence

- `npm run test:hosted` passed all 142 tests on native PostgreSQL 18.6. The suite includes tenant and publication boundaries, an upgrade from a populated migration 005 database, replay of a backfilled zero-cost job and the cold restore of confirmed private bytes.
- The full `tests/*.test.ts` run passed all 904 tests, including the hosted entry and model egress suites. Typecheck passed.
- The production smoke test installed dependencies from the existing npm cache with development and optional packages omitted. Compiled migration, API and maintenance ran without `tsx`. It verified schema replay, migration/login separation, worker expiry reconciliation, readiness during database loss and redacted response logging.

The full production release still requires P0's business and provider decisions, completion of P3 staging, P4 customer-local runner qualification, P5 sandbox qualification, P6 product and operations, and P7 acceptance and release evidence. [Implementation plan](../../AUTOMATECLI_SAAS_IMPLEMENTATION_PLAN_2026-11-16.md)
