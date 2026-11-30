# Hosted console sign-in

The console was a page in the local Next.js workbench, which must not be exposed through the tunnel. The hosted API now serves its own console bundle at `/console/`: React, the console components, compiled Tailwind CSS and the IBM Plex fonts, built by `npm run build:hosted` into hashed files and loaded into memory at startup. The shell carries a strict policy (`default-src 'none'`, scripts and styles from the same origin only, connections limited to the API and the Auth0 tenant, no framing). Only allow-listed asset names are reachable. [Console site](../../patchrecall/server/hosted/console-site.ts)

In Auth0 mode the console signs in with the authorization-code flow and PKCE (S256), without an SDK. The verifier and state stay in session storage only between the redirect and the callback; the callback checks the state, exchanges the code once, removes the code from the address and keeps the access token in memory. Sign-out revokes the AutomateCLI session through the API, then ends the Auth0 session. Introspection mode keeps the existing token form. [Sign-in module](../../patchrecall/src/hosted-console/auth0.ts)

## Verification

| Check | Result |
| --- | --- |
| PKCE module tests (redirect parameters, callback, forged state, provider errors, bad token replies, sign-out order, configuration) | 5/5 passed |
| Console site tests (shell, policy, configuration, hashed assets, traversal and unknown names, methods) | 2/2 passed |
| Compiled-service test, now also loading the console shell and every linked asset from the built API | 1/1 passed |

A real-browser test (`npm run test:browser:auth0`) runs the built console against the hosted API on PostgreSQL and a fake Auth0 tenant over TLS that enforces PKCE and signs tokens. At 1280 and 390 pixels it signs in, loads the workspace, checks that the address and session storage are clean, signs out and confirms the session was revoked, then confirms an unenrolled account is refused. It needs Playwright's Chromium (`npx playwright install`), which is not yet installed on the Windows machine.

Still open: sign-in against the real Auth0 tenant. The work cost ₹0.

## Windows run

Run on Windows with Node 26.13.0 on 1 December 2026 (log kept locally in `integration-audit/saas-2026-12-01-windows/hosted-tests.log`): typecheck exit 0; hosted unit tests 178/178 passed (0 failed, 0 skipped); PostgreSQL integration tests 183/183 passed (0 failed, 0 skipped); compiled-service test 1/1 passed. The PKCE sign-in test and the console site test passed, and the compiled-service test loaded the console shell and its assets from the built API. The real-browser Auth0 test (`npm run test:browser:auth0`) exited 1 before any check ran: Playwright could not launch Chromium because `chrome-headless-shell-1255` is not installed under `%LOCALAPPDATA%\ms-playwright` (`browserType.launch: Executable doesn't exist`), so it needs `npx playwright install` and a re-run. Real-browser sign-in is therefore not yet verified.
