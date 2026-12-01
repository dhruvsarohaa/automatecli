# Review fixes across the new hosted features

Five parallel reviews covered Auth0 sign-in, the hosted console, GitHub publication, operations monitoring, and account and startup wiring. Fourteen defects were fixed, each with a test that fails without the fix.

- **Sign-in:** refetches of Auth0's keys are limited to once a minute while cached keys remain usable, so a key outage no longer slows every request. Expired tokens and clock skew up to the configured limit now give 401 instead of 503. The identity login check refuses write and schema privileges.
- **Console:** a refused, disabled or signed-out account can now sign out of Auth0, so it is no longer signed straight back in. Sign-in is blocked while sign-out finishes.
- **Publication:** closed or merged pull requests on the reused branch no longer block new drafts, and reconciliation works when no pull is open. The worker resumes reconciled operations and hands expired leases to reconciliation, and one failing claim no longer blocks the sweep. Branch names git rejects are refused.
- **Operations:** alerts queued at the end of a delivery pass are delivered. One-shot runs stay alive through retry waits. A changed condition is sent even within the repeat window. The exposure check probes a real runner route and fails when the host is unreachable.
- **Startup and docs:** a refused Auth0 startup no longer leaves database pools open. The setup guides list every required setting, and ADR 0007 describes the tunnel target correctly.

Not fixed: one installation registering a second repository in the same workspace is refused; alerts may be lost if shutdown fails before the flush; an issuer typo at enrollment is accepted (the guide states the exact form).

## Verification

| Check | Linux (Node 22) | Windows (Node 26.13.0) |
| --- | --- | --- |
| Typecheck | Passed | Passed |
| Hosted unit tests | 190/190 | 190/190 |
| PostgreSQL integration suites | 167/167 (runner suite excluded) | 183/183, none skipped |
| Compiled-service test | 1/1 | 1/1 |
| Browser sign-in test | Not run | Not run: Playwright's Chromium is not installed (`npx playwright install`) |
