# GitHub App publication adapter

Owner decision [ADR 0007](../decisions/0007-zero-spend-staging-services.md) selects a GitHub App on a throwaway test repository. Until now publication accepted only local fixture providers. This batch adds the live adapter and keeps it switched off unless the caller opts in explicitly. [Adapter](../../patchrecall/server/hosted/publication/github-app.ts)

- `GitHubAppConnection` signs short-lived App JWTs and requests installation tokens limited to one registered repository and named permissions. Reads request only `metadata` and `contents` read access; publication requests `contents` and `pull_requests` write. Tokens are cached until five minutes before expiry. Requests refuse redirects, bound response size and time, and never put credentials in URLs, arguments or errors.
- `GitHubAppGrantProvider` builds repository snapshots from the installation, repository, default and registered branches, and contribution files read at the exact base commit. Suspended installations, missing installations and removed repositories are reported as revoked; protected or default-branch heads are reported as protected.
- `GitHubDraftPullProvider` lists, creates and updates draft pull requests only from the registered branch in the same repository.
- `GitHubHttpsGitTransport` pushes the exact verified candidate with a compare-and-swap lease. The token travels in `GIT_CONFIG_*` environment entries, not process arguments, and the trusted Git runner now enables exactly one network protocol per call while all others stay blocked.
- `TrustedPublisher` and `PublicationGrantService` accept the `github-app` qualification only with `live: true`; live repository refreshes get a 30-second bound instead of 5 seconds.

## Verification

A loopback fake GitHub checks App JWT signatures, scoped tokens and permissions, serves refs, trees and files from real bare repositories, and accepts pushes through `git http-backend`.

| Check | Result |
| --- | --- |
| GitHub App adapter tests | 10/10 passed |
| Git publisher tests, including a live-mode publish and transport refusals | 19/19 passed |
| Hosted unit tests | 162/162 passed |
| Publication and sensitive-API PostgreSQL suites | 26/26 passed |
| Typecheck | Passed |

The live-mode test ran the full publisher: it refused without `live: true`, then pushed the exact candidate over smart HTTP, opened one draft and recorded every stage to `complete`. The adapter tests caught a least-privilege defect before commit: repository reads had requested a write token whenever the installation allowed writes. Reads now always use a read-only token.

Still open: the hosted service does not yet start a publication service or publisher worker, review-feedback reads use the fixture path only, and nothing has run against real GitHub ([setup guide](../setup/github-app.md)). The work cost ₹0.

## Windows run

On 30 November 2026 the full hosted set ran on Windows with Node 26.13.0 from the committed branch after batch 45: typecheck passed; hosted unit tests 169/169; PostgreSQL integration suites 177/177 with none skipped, including the runner suite; compiled-service test 1/1, with the exposure check against the compiled API. The log is kept locally in `integration-audit/saas-2026-11-30-windows/`.
