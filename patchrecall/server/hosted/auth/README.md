# Hosted authentication boundary

Every request uses exactly one Bearer Authorization header. In the default introspection mode it also makes a fresh server-to-provider token introspection call; Auth0 mode (below) verifies signed access tokens locally instead. Cookies, caller workspace/tenant claims and unsigned JWT contents are not authority. The database separately resolves the authenticated issuer/subject/session to a current account, session and workspace membership before deriving tenant scope. No provider response or resource response is cached.

`HttpIntrospectionProvider` uses [OAuth token introspection (RFC 7662)](https://www.rfc-editor.org/rfc/rfc7662.html). This adapter additionally requires `sub`, `aud`, future `exp` and the provider's `sid` session extension. If returned, `iss`, `nbf` and `token_type` must agree with the configured issuer, current time and Bearer scheme. Provider outages, redirects, malformed/oversized responses and missing required claims fail closed. Tokens and confidential-client credentials are never included in its errors.

The configured issuer must support confidential-client introspection and make revoked sessions/tokens inactive. `sid` is an explicit adapter requirement, not a mandatory RFC 7662 field. Providers without it need another current-session adapter. Supabase `/auth/v1/user` or signature/expiry-only JWT checks do not by themselves establish current-session logout revocation and are not substituted here. Live identity-provider qualification and customer sign-in/enrollment remain deferred; the tests use local HTTP fixtures with a test-only loopback override. The hosted entry point requires HTTPS and never enables that override.

No passwords, account signup or provider accounts are created by this module, and in introspection mode no sessions either (Auth0 mode registers sessions only for enrolled accounts, below). Trusted administration must enroll accounts and provider-session mappings; callers cannot use authentication to create their own memberships. A revoked database session or membership blocks access even when the identity provider still reports the token active.

## Auth0 mode

Set `HOSTED_IDENTITY_MODE=auth0` to accept Auth0-issued access tokens instead of introspection. Auth0 Free offers neither RFC 7662 introspection nor OIDC back-channel logout, so this mode changes how current-session state is established:

- `Auth0AccessTokenProvider` verifies RS256 signatures against the tenant's published keys, and checks the exact issuer (`https://<tenant>/`), the API audience, expiry, issue time and a lifetime no longer than `HOSTED_IDENTITY_MAX_TOKEN_SECONDS` (default 600). It refuses `none`, HMAC, embedded or remote key headers and critical headers. Keys are cached for 10 minutes; an unknown key ID or a failing key endpoint triggers at most one refresh a minute while cached keys are usable, and cached keys remain usable for up to an hour during a key-endpoint outage.
- A post-login Action must copy the Auth0 session ID into the namespaced claim named by `HOSTED_AUTH0_SESSION_CLAIM`. Tokens without it are refused.
- On each request the API's dedicated identity login (`HOSTED_IDENTITY_DATABASE_URL`, group `automatecli_identity`) calls `register_verified_session`. It records the session for an **already enrolled, enabled** account and never creates accounts or memberships. A revoked session cannot be registered again, and a token that expired in flight is refused as unauthenticated (401).
- `POST /hosted/v1/session/revoke` signs out the caller's current session immediately. Disabling the account in the database also takes effect immediately.

Residual risk: logging out at Auth0 directly, or blocking the user there, is not observed by the API. A token already issued keeps working until it expires, at most `HOSTED_IDENTITY_MAX_TOKEN_SECONDS`. Set the Auth0 API's token lifetime to the same value or lower. [Setup guide](../../../../docs/setup/auth0.md)
