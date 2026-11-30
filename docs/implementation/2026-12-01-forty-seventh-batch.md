# Operator account enrollment

`accounts` (`npm run accounts:hosted`, or `node .hosted-build/accounts.mjs` after a build) replaces raw SQL for account administration. It uses the privileged migration connection and offers `create-workspace`, `enroll` (creates the account if needed and grants or changes a role), `remove` (one membership), `disable` (blocks sign-in and revokes every registered session at once), `enable` and `list`. A disabled account is never re-enabled by enrolling it, workspaces being deleted cannot gain members, issuers must be plain HTTPS URLs, subjects cannot carry control characters or padding, and every command prints a JSON receipt. There is still no self-service signup. [Accounts](../../patchrecall/server/persistence/postgres/accounts.ts)

## Verification

The PostgreSQL suite enrolls an Auth0 account, checks that it can then register a session and list its workspace, repeats the enrollment without change, changes the role, removes and restores one membership, disables the account (two sessions revoked, new sign-in refused, enrollment refused), re-enables it (old sessions stay revoked, a new sign-in works), and refuses a workspace being deleted, an unknown workspace and six unsafe values without leaving a partial account. It also drives the command line end to end. 1/1 suite with 5/5 cases passed. The work cost ₹0.

## Windows run

Run on Windows with Node 26.13.0 on 1 December 2026 (log kept locally in `integration-audit/saas-2026-12-01-windows/hosted-tests.log`): typecheck exit 0; hosted unit tests 178/178 passed (0 failed, 0 skipped); PostgreSQL integration tests 183/183 passed (0 failed, 0 skipped); compiled-service test 1/1 passed. The enrollment suite (enroll, idempotent re-enrollment, removal and restore, disable and enable) and the session-registration suites that refuse unknown or disabled accounts passed. The real-browser Auth0 test (`npm run test:browser:auth0`) exited 1 before any check ran: Playwright could not launch Chromium because `chrome-headless-shell-1255` is not installed under `%LOCALAPPDATA%\ms-playwright` (`browserType.launch: Executable doesn't exist`), so it needs `npx playwright install` and a re-run.
