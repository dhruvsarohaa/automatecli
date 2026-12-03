# Durable dispatch foundation

Package 3.2 uses the PostgreSQL transaction/outbox fallback in ADR 0002. Job admission, the capacity reservation, quota counters and one outbox intent commit together. There is no external broker, customer worker endpoint, default repair executor or model startup. This is a service-side foundation qualified on disposable local PostgreSQL; enrolled customer runners and outbound TLS are package 4.1.

## Admission and authority

The operator registers an enabled `dispatcher_workers` row and a project execution template with the complete P2 job envelope and independent authority. Templates contain the approved local alias, runner/version, snapshot identity, check/tool grants, immutable settings and limits. Commands, grants, source identities and secrets are never accepted from the submission body. Admission seals the current draft task, authenticated scope, attempt, reservation and bounded deadline through `createExecutionState`.

Current admission supports local execution, an Ollama route, zero cost, at most two attempts and no secret references or input artifacts. This does not start Ollama. Cloud requests receive an explicit refusal; there is no automatic mode or paid-provider fallback. Scheduling a draft freezes its task. Duplicate idempotency keys return the original logical job; reusing a key for a different request conflicts.

Defaults are global pending 32/active 2, tenant pending 8/active 1 and worker active 1. A pending counter covers every unsettled job, including leased and reconciliation work. A held reservation covers work that may still be running. Assignment rotates tenants by their last assignment time, then selects the oldest compatible job. These are bounded local defaults, not advertised production capacity.

## Worker control and recovery

`PostgresDispatcher` uses a separate restricted login belonging to `automatecli_worker`. Startup verifies role membership, ownership and forced row policies. Keep API, worker and operator credentials separate; customer runners and repository tools must never receive database credentials. Register an explicit `RegisteredExecutor` before using `DurableWorker`; its capability check is pure and its execute/stop results must confirm owned-process exit.

Leases use increasing fencing tokens, a 15-second heartbeat and a 90-second expiry bounded by the immutable deadline. State, lease and acceptance time come from the database. Full P2 reduction validates ordered/deduplicated events and candidate/check/review evidence. Job completion is separate from its verification verdict. Heartbeats and events recheck current worker, session, membership and template authority and expiry before commit. Outbox delivery is at least once: a lost acknowledgement permits redelivery, so a consumer must deduplicate the message ID.

Cancellation invalidates active event/heartbeat acceptance and requests executor stop. Expired leases or uncertain worker outcomes enter reconciliation and retain their reservation until a trusted stop acknowledgement or independent reconciliation confirms exit. Never infer stopped processes from a lost heartbeat. The SDK aborts execution on stop, lost authority or deadline, awaits registered cleanup and retains capacity when cleanup fails.

Only a trusted operator/service may reconcile with the current job revision. Retry requires confirmed stopped work, reviewed safe effects, a live original deadline and a remaining immutable attempt allowance. It creates a fresh attempt/fence without changing the task, mode, settings, source or grants. Sweeping between retry authorization and claim ignores the stopped previous lease, while still checking the current deadline and authority. Aborting settles the job without running an automatic repair. There is no public reconciliation route.

Customer job/event projections omit admission session identity, authority, lease credentials and private artifact keys. Event cursors increase across attempts; sequences restart only within an explicitly authorized new attempt. Bounded history permits reconnect/replay without duplicate state changes.

## Migration and qualification

Migration 002 is append-only after checksum-pinned 001. It adds scheduling settings/tenant quotas, registered workers/templates, jobs/attempts/reservations/events and the outbox. The API can only use guarded submission/cancellation functions. The NOLOGIN control role has narrowly granted table/function access; its temporary schema-create grant is revoked after function construction. A deployment runs migrations explicitly through the operator connection; startup never migrates.

Run `npm run test:hosted` serially to exercise actual native PostgreSQL and HTTP admission, quotas, fencing, duplicate events/outbox delivery, cancellation, worker termination, fairness and reconciliation. `tests/durable-worker.test.ts` covers supervisor races with controlled adapters. Tests use owned disposable processes and no live model. Production capacity/load, managed-provider revocation, signed artifact bytes, customer enrollment, networked execution and hostile-code isolation remain separate gates.

Rollback stops hosted admission/workers and restores compatible source while preserving ledger/history and standalone data. Do not drop an applied migration or release held reservations just to make a queue appear idle. Inspect stopped work and reconcile before resuming.
