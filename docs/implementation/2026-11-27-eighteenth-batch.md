# Approved-source runner artifact transport

Package 4.4 now has an opt-in HTTPS runner path to the existing private artifact store. A paired device requests a short-lived upload grant for a particular file length, SHA-256, role and media type. The resulting confirmation belongs to the exact workspace, job, attempt, lease and fence. The grant rotates on repeated issuance with the same request identity. Replaying a successful transfer returns the existing confirmation.

Migration 010 grants the separate artifact role access to the existing device authorization function. The service rechecks the device and job before accepting the body and before committing a confirmation. The fixture verified that a revoked device cannot confirm even when its private bytes reached disk. The existing bounded orphan reconciliation path owns cleanup of an expired, unconfirmed transfer.

This work uses the existing local private filesystem provider behind an explicit service setting. The handler accepts only immutable approved-source, zero-cost local jobs with current authority. Metadata-only CLI repairs keep their source and evidence on the workstation. The transfer is available through `RunnerClient`; the current `runner start` execution profile still uses metadata-only leases. [Operator configuration and wire contract](../../patchrecall/server/hosted/runner.md#transfer-approved-source-artifacts-in-a-local-fixture)

## Verification

- 14 runner tests passed using native PostgreSQL and verified loopback TLS, including Windows installation, repair and apply. The upload cases rejected another paired device, the wrong workspace or fence, a rotated grant, corrupted bytes and an installed metadata-only runner attempting to upload.
- 23 artifact, migration and startup tests passed. The upload fixture verified exact bytes through the independent resolver, and revocation during the transfer left zero confirmation records.
- 105 private storage, protocol and publisher tests passed. The publisher fixture used exact local Git operations and a simulated GitHub draft PR.
- Typecheck, hosted build and the offline smoke test using isolated production dependencies passed.

## Remaining work

The remaining publication work is to send the exact runner-produced artifact manifest and verification evidence through the trusted event ledger, then drive preview, approval and an exact draft PR through the publisher. The customer journey also has open UI, Linux, real non-Git model and feedback acceptance cases. Qualification stayed on local infrastructure under the ₹0 cap.
