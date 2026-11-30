# Auth0 sign-in foundation

Owner decision [ADR 0007](../decisions/0007-zero-spend-staging-services.md) selects Auth0 Free. Auth0 Free has no token introspection and no OIDC back-channel logout, so the existing introspection-only design could not use it directly. This batch adds a second identity mode that keeps immediate revocation inside AutomateCLI and bounds what Auth0 cannot report.

- `Auth0AccessTokenProvider` verifies RS256 access tokens locally against the tenant's published keys, with exact issuer, audience, expiry and maximum-lifetime checks and a required namespaced session claim. It refuses unsigned, HMAC and embedded-key tokens, rate-limits key refreshes for unknown key IDs, and tolerates a key-endpoint outage for up to an hour with cached keys. [Verifier](../../patchrecall/server/hosted/auth/auth0.ts)
- Migration 20 adds the `automatecli_identity` role and `register_verified_session`, which records a session only for an enrolled, enabled account and never re-activates a revoked one. `revoke_current_session` lets the application sign out only its own current session. The application login now refuses to start if it can register sessions or belongs to the identity role. [Migration](../../patchrecall/server/persistence/postgres/020_verified_sessions.sql)
- `POST /hosted/v1/session/revoke` signs the caller out. `HOSTED_IDENTITY_MODE=auth0` wires the verifier, a dedicated identity login and startup role checks into the hosted entry point; introspection remains the default. [Auth README](../../patchrecall/server/hosted/auth/README.md)

Residual risk: logging out at Auth0 itself, or blocking a user there, is not seen by the API until the current token expires (at most 10 minutes by default). Sign-out through AutomateCLI and disabling the account take effect immediately.

## Verification

Linux copy of the source, native PostgreSQL 18.6, Node 22.23.5.

| Check | Result |
| --- | --- |
| Auth0 verifier and existing introspection tests | 30/30 passed |
| Session registration, sign-out and HTTP end-to-end suite | 7/7 passed |
| Hosted unit tests, including new configuration refusals | 150/150 passed |
| Other PostgreSQL suites (runner suite excluded on Node 22) | 161/161 passed |
| Compiled-service production test | 1/1 passed |
| Typecheck | Passed |

The HTTP test signs tokens with a local RSA key served from a loopback key endpoint. An enrolled account is admitted on first use; an unenrolled subject receives 401; signing out refuses a newly signed token for the same session while a second browser session continues; a tampered signature receives 401.

Still open: the console's browser sign-in flow, account enrollment tooling, and qualification against a real Auth0 tenant ([setup guide](../setup/auth0.md)). The work cost ₹0.

## Windows run

On 30 November 2026 the full hosted set ran on Windows with Node 26.13.0 from the committed branch after batch 45: typecheck passed; hosted unit tests 169/169; PostgreSQL integration suites 177/177 with none skipped, including the runner suite; compiled-service test 1/1, with the exposure check against the compiled API. The log is kept locally in `integration-audit/saas-2026-11-30-windows/`.
