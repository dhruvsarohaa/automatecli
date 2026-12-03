# Seventh implementation batch: scoped secrets, confirmed artifacts and model egress

Date: 17 November 2026, IST. Package **3.3 is complete for local injected-provider qualification**. The frozen candidate passed **332 fresh tests**: 118 actual PostgreSQL/HTTP tests and 214 protocol/authentication/storage/egress tests, with no failures, skips, cancellations or TODOs. **668 unchanged standalone tests retain their prior source-compatible evidence**, giving 1,000 passing tests across recorded revisions. Typecheck, production build and all three production browser suites at 1280/390 px passed. New paid commitments: **US$0**. Ollama stayed off; P3 continues with 3.4.

## Delivered behavior

The hosted API now supports scoped encrypted-secret creation, metadata/list/read, exact-revision rotation and irreversible revocation through an explicitly injected private service. Values never have a read/resolve HTTP route. Each version uses a dedicated AES-256-GCM data key/nonce, with authenticated context bound to tenant, workspace, project, secret ID, version and purpose. The wrapping provider is injected; no production master key or environment/global credential fallback is generated. Temporary key/byte buffers are erased, including late provider results after bounded timeout. Trusted consumers bind the existing SecretResolver to declared project/purpose/version grants and check current authority/revocation on every resolution. Model consumers cannot substitute repository/check credentials.

Migration 003 adds scoped metadata, immutable ciphertext versions and metadata-only audits. The separate restricted `automatecli_secrets` role can decrypt only within a current writer scope; API credentials cannot read ciphertext or write secret authority. Composite ownership, forced row policies, authority/secret-row locks, version CAS and atomic audits preserve isolation and revocation semantics. A supported revocation cannot be undone through table updates. The native canary suite includes an actual unrelated child process whose environment does not inherit vault values.

Migration 004 adds exact artifact transfer/confirmation provenance and durable storage reservations while preserving historical metadata. Only independently confirmed bytes can authorize download or P2 evidence. Grants load authoritative job/attempt/runner/lease/fence and immutable hash/size/role/privacy limits; clients cannot authorize an object by its path prefix. Existing metadata-only jobs cannot upload source/diff/log bytes. Current admission remains local/Ollama/zero cost/no secrets/no input artifacts. No public runner upload or model route is enabled.

The local byte provider streams bounded data into private staging files, hashes/counts actual bytes, publishes without overwrite and independently verifies reads. Upload confirmation checks current token/expiry/authority again after streaming and at deferred SQL commit. Full composite keys bind transfer, confirmation, legacy metadata, project/run and execution assignment. Wrong scope/fence, incomplete bytes, corruption, cancellation and stale grants fail. Confirmed records feed the dispatcher through its trusted artifact resolver; verification provenance remains runner-reported for customer-local execution.

Download capabilities are opaque high-entropy credentials, stored as hashes and redeemed in headers. They are account/workspace/artifact bound, at most 60 seconds and one use, with a one-winner CAS for concurrent redemption. Current membership is rechecked after byte verification. Old execution-lease expiry does not prevent an authorized owner from retrieving historical evidence. HTTP delivery is a private/no-store attachment; metadata/events/exports omit private object keys and grant credentials.

Uncertain uploads retain storage reservations. Internal orphan reconciliation requires independently confirmed producer stop, terminal revocation, verified removal of both partial staging and final bytes, then idempotent quota settlement. It cannot infer stopped work from expiry. Actual producer SIGKILL tests cover interruption during the body and after immutable publication before SQL confirmation. The qualified default is 1 MiB per object, 64 MiB/1,024 retained objects; immutable job limits may be smaller. Full retention/export/deletion of successful artifacts remains 6.3.

The model-egress primitive starts with an empty fixed operator registry. Routes pin exact HTTPS host/port/path/model/version, deny unsafe URLs and private/internal targets, validate every DNS answer, and connect to the validated numeric IP with original-host TLS SNI/Host. No second lookup, global fetch/proxy environment, pooled fallback, redirect or automatic retry is used. Requests, responses and deadlines are bounded. Secrets resolve only through a fresh route-bound model-purpose bridge; errors omit values/URLs/provider bodies. Missing or invalid provider token usage is unknown. These synthetic tests invoke no actual provider or local model, and no admitted cloud gateway is enabled.

## Framework security patch

The sixth batch independently recorded [GHSA-mfr8-8qww-v76h](https://github.com/advisories/GHSA-mfr8-8qww-v76h), a moderate Next.js root-parameter disclosure involving `use cache` through `unstable_cache`. This batch pins **Next.js 16.4.6**, replacing 16.4.2. Only Next.js, `@next/env` and its platform SWC lock entries changed; other dependency versions remain intact. The frozen candidate's `npm audit --omit=dev --json` reports **zero production findings**. Existing development-dependency observations remain in earlier reports; no forced/full dependency audit fix was run. The patch passed clean installation, typecheck, build and the existing desktop/mobile browser matrix.

## Frozen evidence and preservation

Starting source matched sixth-batch revision 1: **833 source files and 18 documents**, zero drift. HEAD remains `fe2f2dc64d248d6f0a74c4155817f86cf40e351b`; the index and standalone history are preserved. Final candidate revision **1** contains **859 files**, manifest SHA-256 `6b0b228ec5530c114dc5b55a8c60b2a5bbbf6ed5a74c582e139242281cfbece4`. There are 26 added files and 10 changed pre-batch files; all 823 other source files match the baseline. Migrations 001/002 remain byte-identical and independently checksum-pinned.

| Check | Frozen candidate result |
| --- | --- |
| Clean root/application installation | Passed |
| Serial actual PostgreSQL/HTTP | **118/118 passed** |
| Protocol/auth/startup/SDK/crypto/private provider/model egress | **214/214 passed** |
| Historical standalone compatibility | **668 previously passed**; source/dependency compatibility verified with original provenance |
| Typecheck / production build | Passed |
| Production dependency audit | Zero findings |
| First/second/fourth browser suites | Passed at 1280 and 390 px; no page errors |
| Changed/new source whitespace | **36 files**, no defects |
| Source/export/baseline preservation | Zero drift; HEAD/index and **840 protected files** preserved |
| Shutdown | No Ollama process/11434 listener or owned PostgreSQL process remained |

Native suites used PostgreSQL 18.6 on disposable SCRAM-authenticated loopback clusters, serially, with 16 MiB shared buffers, 1 MiB work memory and 24 connections. They cover unrelated and same-owner/different-workspace boundaries, viewer/purpose/version grants, ciphertext/context substitution, current membership/session expiry/revocation, audit/CAS rollback, pool reopen, unsafe private logins and direct sensitive column grants, additive migration replay/rollback, full artifact project/run/transfer/fence foreign keys, concurrent quota reservations, one-use downloads, corruption, producer loss/orphan recovery and grant expiry during a held authority lock. Legacy scheduling/dispatch/fencing suites also reran at the final export.

The 214-test group includes **83 synthetic model-egress tests**, five crypto tests and five real private-file provider tests alongside the refreshed protocol/auth/SDK checks. The native HTTPS option test intercepts/restores Node's request function; it checks numeric destination/SNI/Host without making a network request. Ephemeral wrapping keys and byte directories are test-only, explicitly injected resources.

The compatibility script hashes every source file, computes literal TypeScript dependency closures and checks external Next.js imports and changed lock entries. The old startup and durable-worker tests intersect changed dependencies and rerun. All protocol/auth/SDK and native SQL/HTTP tests also rerun. The 668 carried standalone tests keep their fifth-batch revision-1 provenance and earlier evidence chain; they are not relabelled as fresh executions. Framework behavior is separately checked by build and real production browser rendering with intercepted deterministic APIs.

Next.js generated TypeScript references are retained separately, then frozen references restored before hash verification. Pre-freeze HTTP work found a test expected 404 when a different account/workspace borrowed a grant; the service correctly returned 403 for grant binding. The assertion was corrected without weakening authorization. Review found and fixed partial-staging cleanup, commit-time grant expiry, exact metadata provenance and sensitive column/RLS guards before the candidate export; frozen checks retain the final behavior. No frontend source, local credentials, outcome history or prior reports were rewritten.

## Limits and next package

The development API remains plain HTTP on numeric loopback. Private providers are enabled only through explicit service injection; the default entry point has no generated production key or byte directory. The artifact-service credential has trusted cross-tenant coordination access, while secret resolution applies current workspace RLS. Neither credential belongs to customer runners, repository tools or sandboxes.

This qualifies local encrypted lifecycle, application-mediated capabilities, disk bytes, PostgreSQL confirmations and synthetic egress. It does not qualify managed KMS/object storage, provider signed URLs, deployed TLS, live identity/logout semantics, networked device credentials, production backup/restore or real paid model calls. Secret strings already returned to trusted consumers cannot be erased or retroactively revoked; no caching is provided. The local provider requires an operator-owned directory inaccessible to untrusted users and does not defend against privileged filesystem attackers. Real provider/key persistence and Windows service ACL deployment remain future gates.

Rollback preserves applied schema history, ciphertext versions/revocation and confirmed objects. Stop admission/private services, restore compatible source, and use a verified backup before a schema downgrade. Do not remove key material that decrypts retained versions, release uncertain producer reservations, or rewrite old evidence to satisfy a new contract.

Evidence: `integration-audit/saas-2026-11-17-seventh-batch/verification-summary.json`, exact check/log records, source manifest/compatibility/preservation, private provider/producer fixtures and browser outputs. Next: **3.4 scoped GitHub App grants and a trusted publication ledger**, locally qualified with explicit immutable candidate objects/disposable Git remotes before live-provider adoption. P0 decision inputs, P3 deployment and production release gates remain open under the US$0 operating cap.
