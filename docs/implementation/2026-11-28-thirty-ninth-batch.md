# Hosted queue and identity monitoring

The maintenance process now writes a redacted queue snapshot after each sweep. It records the number of queued jobs, the age of the oldest current queue entry and the number of jobs awaiting reconciliation. A wait of 60 seconds raises a local warning by default. Operators can adjust the threshold with `HOSTED_QUEUE_WARN_SECONDS`. The warning repeats after a new delay interval or a process restart. The API also records how long identity verification takes and whether it succeeded, refused access or could not reach a working provider.

The compiled-service test exercised the warning with a simulated two-minute queue wait, a leased job entering reconciliation, and the backlog returning to zero. It verified all three identity outcomes over certificate-verified loopback HTTPS and checked the telemetry fields for private data. Existing artifact and backup expiry cases passed through the same maintenance process. Typecheck and all 27 focused authentication and hosted-entry tests passed. [Operator runbook](../../patchrecall/server/hosted/README.md#respond-to-local-hosted-incidents)

The qualifying tests used disposable local services at ₹0. Hosted alert delivery, model-provider latency, budget drift, and publication reconciliation monitoring remain open.
