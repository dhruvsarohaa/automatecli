# Hosted budget monitoring

Migration 18 adds a `budget_health()` database function. It returns only global totals and flags: paid mode, the global cap, current exposure, settled and pending charges, and whether the global cap is exceeded. It also counts tenants over their cap, unresolved platform operations, unresolved operations on closed jobs or jobs awaiting reconciliation, and receipts above their reserved maximum. The function takes no arguments and returns no tenant, job or receipt identifiers. Only the restricted worker role can call it; the application and metering roles are refused. A partial index keeps the above-maximum receipt count cheap. [Migration](../../patchrecall/server/persistence/postgres/018_budget_monitoring.sql)

Each maintenance pass emits a `budget_health` event. It emits a `budget_attention` warning when a cap breach, unresolved charges needing reconciliation or an above-maximum receipt first appears or changes. It emits `budget_monitor_failure` if the snapshot cannot be read. A tenant without a cap row counts as having a zero cap, which matches how admission refuses charges. [Operator runbook](../../patchrecall/server/hosted/README.md#respond-to-local-hosted-incidents)

## Verification

The suites ran against native PostgreSQL 18.6 from the project's embedded PostgreSQL package, in a Linux copy of the source on Node 22.23.5.

| Check | Result |
| --- | --- |
| Usage and budget suite, including synthetic charges | 6/6 passed |
| Migration, persistence and queue-boundary suites | 35/35 passed |
| API, deletion, secrets, artifacts, jobs, job API and dispatch suites | 87/87 passed |
| Publication, runner and sensitive API suites | 34 passed, 2 failed, 2 skipped; the failures are one runner case and its parent (see below) |
| Hosted unit tests | 143/143 passed |
| Compiled-service production test | 1/1 passed |
| Typecheck | Passed |

The synthetic charges covered a zero-cost upgraded job, concurrent paid starts sharing tenant and global caps, unknown charges kept pending across cancellation and reconciliation, the operator stop, and a provider receipt above its maximum. The test then lowered both caps and checked the full snapshot and the warning from a separate maintenance process. This batch added a check that removing a charged tenant's cap row raises the tenant breach count, and that restoring it returns the original snapshot.

The runner failure was the bundled-launcher checksum case. The launcher refused to start because it requires Node 24 or 26 and this environment had Node 22. That case does not touch the budget ledger. The two skipped cases need the installed runner and an OS credential vault. It should be rerun on Node 24 together with the full suite.

The work cost ₹0. External alert delivery, live provider billing, model-provider latency and publication reconciliation monitoring remain open.

## Windows rerun

On 28 November 2026 the full hosted set ran on Windows with Node 26.13.0, using the committed source on branch `saas/hosted-foundation`. Typecheck passed; hosted unit tests 144/144; PostgreSQL integration suites 170/170 with none skipped, including the bundled-launcher checksum case and the native credential-vault cases; compiled-service test 1/1. [Test log](../../integration-audit/saas-2026-11-28-windows/hosted-tests.log)
