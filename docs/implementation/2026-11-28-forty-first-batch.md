# Hosted publication monitoring

Migration 19 adds a `publication_health()` database function for draft-PR and PR-update operations. It counts open operations in four states: holding a live lease, waiting for a publisher, stalled, or marked for reconciliation. An operation is stalled when its lease has expired, or when it stopped after a push or PR intent and the outcome is unknown. Until now, a stalled operation stayed silent until a publisher next tried to claim it and moved it to reconciliation. The function also returns the age of the oldest waiting operation and of the oldest stalled or unreconciled one. It takes no arguments and returns no operation, job, workspace or repository identifiers. Only the restricted worker role can call it. It reuses the read access that migration 14 gave the maintenance owner role, so no new table grants were needed. [Migration](../../patchrecall/server/persistence/postgres/019_publication_monitoring.sql)

Each maintenance pass emits `publication_health`. It emits a `publication_attention` warning when stalled or unreconciled operations first appear or their counts change, and `publication_monitor_failure` if the snapshot cannot be read. [Operator runbook](../../patchrecall/server/hosted/README.md#respond-to-local-hosted-incidents)

## Verification

The suites ran against native PostgreSQL 18.6 from the project's embedded package, in a Linux copy of the source on Node 22.23.5.

| Check | Result |
| --- | --- |
| Publication suite, including the new health case | 16/16 passed |
| Migration, persistence, queue-boundary and usage suites | 41/41 passed |
| API, deletion, secrets and dispatch suites | 50/50 passed |
| Artifacts, jobs, job API, sensitive API and runner suites | 56 passed, 2 failed, 2 skipped |
| Hosted unit tests | 143/143 passed |
| Compiled-service production test | 1/1 passed |
| Typecheck | Passed |

The new case approves a draft and checks the snapshot changes as the operation waits, is claimed, stalls after a push intent with an expired lease, and moves to reconciliation on the next claim. It runs the maintenance process once with the restricted worker login and checks the `publication_health` event and the `publication_attention` warning. It checks that neither contains the operation, job or workspace ID or the repository name. The application and publisher roles are refused.

The two failures are the bundled-launcher case and its parent, unchanged from batch 40: the launcher requires Node 24 or 26. The two skipped cases need the installed runner and an OS credential vault. Both should be rerun on the Windows machine with Node 24.

The work cost ₹0. External alert delivery and model-provider latency monitoring remain open.

## Windows rerun

On 28 November 2026 the full hosted set ran on Windows with Node 26.13.0, using the committed source on branch `saas/hosted-foundation`. Typecheck passed; hosted unit tests 144/144; PostgreSQL integration suites 170/170 with none skipped, including the bundled-launcher checksum case and the native credential-vault cases; compiled-service test 1/1. [Test log](../../integration-audit/saas-2026-11-28-windows/hosted-tests.log)
