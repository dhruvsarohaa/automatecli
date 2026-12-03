# Live GitHub publisher worker

`publisher` (`node .hosted-build/publisher.mjs`) runs the GitHub App publication path that batch 44 added. Live publication is off unless `HOSTED_PUBLICATION_LIVE=1` is set with the App ID, an absolute key path, the repository list and an absolute operator store directory. [Worker](../../patchrecall/server/hosted/publisher.ts) [Live publication](../../patchrecall/server/hosted/publication/live.ts)

- `run` sweeps for approved, unleased operations, claims each with the existing fenced lease, fetches the approved base branch into an operator-owned bare store with a read-only token, rebuilds and verifies the exact candidate from the runner's confirmed evidence, then pushes and opens the draft through the GitHub App. A failure leaves the operation for reconciliation and emits `publication_failure`.
- `register` binds one registered repository to a project, reading the installation's account from GitHub.
- The API builds the same live publication service when enabled, so the console's preview, approval, status and reconciliation actions use real GitHub. It refuses to start live publication without the artifact store.
- A base commit that has vanished from its branch is reported as a revision conflict instead of being guessed.

## Verification

| Check | Result |
| --- | --- |
| Base-store tests (single read-only fetch, idempotence, vanished base, unregistered repository, unsafe ref) and configuration refusals | 2/2 passed |
| Compiled-service test, building `publisher.mjs` and `accounts.mjs` | 1/1 passed |
| Hosted unit tests | 178/178 passed |
| PostgreSQL suites other than the runner suite | 167/167 passed |

The installed-runner suite now publishes through the live worker: a real installed runner shares a checked candidate, the owner approves a draft, and the worker fetches the base from a fake GitHub, rebuilds the candidate in its own store, pushes it over smart HTTP and opens the draft. The suite's later follow-up feedback and update steps continue from that draft. This suite runs on Windows.

Still open: review-feedback reads from real GitHub, and the run against the real test repository. The work cost ₹0.

## Windows run

Run on Windows with Node 26.13.0 on 1 December 2026 (log kept locally in `integration-audit/saas-2026-12-01-windows/hosted-tests.log`): typecheck exit 0; hosted unit tests 178/178 passed (0 failed, 0 skipped); PostgreSQL integration tests 183/183 passed (0 failed, 0 skipped); compiled-service test 1/1 passed. The base-store test passed, and the integration test in which a paired HTTPS runner reaches owner approval, an exact draft and a feedback-based update passed, as did the installed-runner repair tests. The real-browser Auth0 test (`npm run test:browser:auth0`) exited 1 before any check ran: Playwright could not launch Chromium because `chrome-headless-shell-1255` is not installed under `%LOCALAPPDATA%\ms-playwright` (`browserType.launch: Executable doesn't exist`), so it needs `npx playwright install` and a re-run.

## Review feedback from GitHub

`GitHubAppGrantProvider.readFeedback` now reads a draft's review feedback with a read-only token (`metadata` and `pull_requests`). It confirms the pull belongs to the registered repository and its head equals the requested commit, then makes one bounded GraphQL request for review threads (with resolution and outdated state), conversation comments and review summaries. Comments on other commits or outdated threads are marked stale, bots are flagged, and bodies are bounded. Because the feedback schema allows at most 32 items, a pull with more feedback, or any list with another page, is refused rather than returned partially. Adapter tests: 12/12 passed, including a full feedback snapshot and the refusals; typecheck passed. Whether `pull_requests: read` alone covers conversation comments over GraphQL is confirmed only against the fake.
