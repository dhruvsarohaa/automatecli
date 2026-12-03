# Tenth implementation batch

23 November 2026 (IST). Work advanced the customer-local runner under the confirmed ₹0 operating cap.

## Pairing and transport

Migration 007 adds the workspace device ledger. The owner issues an expiring pairing code. A runner retrieves the bound workspace identity, then prompts for its UUID before redeeming. Only one concurrent request can consume the code. The service keeps separate digests for the pairing secret and the random device credential. A revoked or expired credential loses access. Owner, viewer, unrelated tenant, application login, runner login and worker login boundaries are checked separately.

Migration 008 adds an atomic device-authority check inside queue transactions. The local HTTPS test used one same-workspace job with an approved sharing template, a metadata-only job and an unrelated workspace's job targeting the same runner ID. The paired device could only lease the approved job from its own workspace. An outbound reconnect recovered the same lease, fence and accepted sequence/cursor. Replayed events deduplicated, sequence gaps and a stale fence failed, and revocation stopped pull and renewal. The lease reservation survives uncertain producer loss until reconciliation.

## CLI and bundle

The runner CLI supports pairing, registration, status, starting presence and revocation. On Windows it passed an HTTPS enrollment and a separate-process status read using the real Windows Credential Manager. The client retains the locally saved random credential across an ambiguous pairing response, then checks that credential against the service. The optional lease transport has typed pull, renewal and event requests. The CLI presence loop does not start project tools while local alias and command authorization remain unfinished.

`npm run build:runner` produces a self-contained Node bundle and SHA-256 manifest. A scratch copy launched with no project dependencies and a changed copy produced a different digest. The build targets Node 24. Native verification used Node 26.13 on Windows. The Linux Secret Service adapter, signed distribution, update/rollback and uninstall still require qualification.

## Evidence

- All 151 hosted integration tests passed on native PostgreSQL, including the new pairing, Windows vault, HTTPS lease, replay and expired-lease cases.
- All 95 selected dispatcher, protocol, renewal and entry-point regression tests passed.
- Typecheck and the offline production-only hosted deployment smoke test passed. The production smoke test used the default loopback deployment profile. Runner enrollment and transport used a separate certificate-verified HTTPS fixture.

External ingress, local command and repository execution policy, reported artifact delivery, production integrations and P5–P7 remain open. [Implementation plan](../../AUTOMATECLI_SAAS_IMPLEMENTATION_PLAN_2026-11-16.md)
