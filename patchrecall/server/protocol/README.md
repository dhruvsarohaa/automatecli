# Execution contracts

This module defines strict Zod wire schemas and a pure state reducer for package 2.2. It does not implement a dispatcher, database, durable queue, HTTP endpoint, runner enrollment, receipt signing, sandbox, uploader, model execution or publication service. It is not yet the transport for the standalone workflow.

## Trust boundary

Parse runner payloads with the exported schemas and reducer. `JobAuthority`, `AcceptanceContext` and `ApprovalContext` are **server records**, never runner request bodies. Load the job digest, budget reservation, scoped grants, current ledger revision/digest/lease and completed artifact metadata independently. An object prefix, supplied checksum, supplied actor or supplied state revision conveys no authority.

Lease issuance and attempt reassignment are trusted control-plane operations. The caller authenticates the assigned runner and serializes their returned state with a compare-and-swap on the ledger revision. The reducer checks an authoritative snapshot; it does not itself provide atomic persistence or concurrency exclusion. A future event service must persist the state and event receipt together, and keep lease assignment and object completion in that same fencing boundary.

Every object reference matches the entire server-known descriptor: ID, private key, SHA-256, byte size, role, media type and tenant/workspace/project/run/attempt scope. Output uploads must have a completed receipt for the current runner/lease/fence before a manifest is accepted. Evidence may reference only declared artifacts; it rechecks storage confirmation at acceptance. A renewed lease can use artifacts already accepted under its earlier fence in the same attempt. Reassignment starts fresh input declarations and archives earlier output/evidence summaries.

## Immutable jobs and bounds

Wire, policy, verification, settings and check-plan versions are separate. The server-issued digest binds the entire envelope; settings and check-plan digests are also checked independently. Local repository aliases and tool/model/secret references are opaque and resolved through scoped grants. Wire objects reject extra raw settings credentials, environment maps, absolute local paths and repository URLs.

Strings have UTF-8 byte limits, arrays have file/event/argument/finding count limits, and jobs/manifests/events have aggregate byte limits. `maxArtifacts` and `maxArtifactBytes` apply independently to input and output artifacts. The input byte budget includes task text and input objects; the output byte budget sums all accepted output objects across manifests. Input objects must already be platform-complete when the job is issued.

The envelope pins runtime/model limits, deadline and budget reservation. Actual token/cost reservation accounting, uploaded-content hash verification, file-path enforcement, source-sharing consent, tool execution policy and privacy filtering belong to the future execution/admission services. A schema cannot identify credentials hidden in arbitrary task text or arguments. Grant existence and an issued digest do not replace those services.

## Replay and lifecycle

Canonical hashing uses JSON scalar encoding, preserves array order, omits undefined optional object properties and sorts object keys in JavaScript UTF-16 code-unit order, independent of locale. Call `protocolDigest` on parsed JSON records and reducer states. This convention is versioned with the wire contract; it is not a claim of RFC 8785 compatibility.

Events require the current attempt, runner, lease and increasing fencing token. New effects require a live lease within the immutable deadline, contiguous sequence and unused deduplication ID. An exact duplicate returns the same frozen state without another revision; reused IDs/sequences with different content fail. A duplicate under a stale attempt or token still fails. A current-token duplicate can be acknowledged after expiry because it performs no effects.

`replayExecution` consumes the original server acceptance contexts and timestamps. Replaying against today's clock would invalidate historic leases and object confirmations. Replay performs no external actions and reconstructs the same lifecycle, verdict, progress, artifacts, receipts and attempt summaries.

Lifecycle and verification are distinct. `completed` preserves `pending`, `verified`, `needs-attention`, `blocked` or `no-proposal`; it never supplies missing evidence. Runner `no-change` produces `no-proposal`, which says nothing about whether the user's task was satisfied. A change/security-change cannot fabricate a verified change with the baseline SHA or tree.

## Evidence and approval

Verification binds the candidate SHA/tree/base, full configured commands, exit/error states, complete review and reviewer identity, integrity coverage/flags, policy/check-plan versions and digests, model route/version and runtime/version. Verify jobs additionally require `task.verifyTarget`, pinning the server-selected candidate SHA/tree and comparison base in the issued job. Internally consistent evidence for a different candidate is rejected. Missing checks, unavailable tooling/review or unsafe integrity block eligibility. Failed checks or review findings/incomplete coverage require attention. Best-effort/skipped review never becomes clean review. Security changes must also match their pinned finding, advisory snapshot and baseline lockfile, show the baseline finding present and candidate finding absent, and use changed lockfile contents.

Local provenance is `customer-runner-reported`; cloud provenance is `platform-executed`. These labels describe the assigned boundary. They are not signatures or proof that a local machine's owner could not modify tests.

Approval requires a completed eligible changed candidate, authenticated user, exact title/body, action, current target, candidate/evidence/check-plan/policy digests and live expiry. Remote targets pin repository grant, base and expected head. Local apply targets separately pin opaque alias, snapshot, source fingerprint and base. `ApprovalContext.expectedTarget` must be refreshed from the current server/runner source before approval; comparing two caller-supplied targets is insufficient.

An eligible Verify candidate can be consumed by a separately approved publication action, still bound to `task.verifyTarget`. This grants no edit permission to the Verify execution. Ask/no-proposal cannot publish. Validation returns a frozen approval record; it does not issue credentials, apply files or create a PR.
