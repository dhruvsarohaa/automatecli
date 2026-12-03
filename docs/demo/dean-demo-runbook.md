# AutomateCLI — live demo runbook

AutomateCLI finds and fixes bugs in a real Git repository using a coding model that runs entirely on this laptop (Ollama, qwen2.5-coder 7B). Nothing leaves the machine. Every fix is made on a separate branch, re-tested, and reviewed before it can be saved.

## Before the demo (10 minutes ahead)

1. Plug the laptop in, and set sleep to **Never** (Settings → System → Power).
2. Close other heavy apps (the model needs about 7 GB of RAM).
3. Double-click `tmp\demo-restart.cmd` in the project folder. It:
   - restarts Ollama with a 32K context and keeps the model loaded for 4 hours,
   - runs the gateway and timeout unit tests,
   - starts AutomateCLI at http://127.0.0.1:3000.
4. Open http://127.0.0.1:3000/workspace and pick **shop-cart** in the left sidebar.
5. Have the completed run f1df2a61 (2 Dec, "Checks passed · review clear") open under **History**, as a backup.

## The bug (show this first, 1 minute)

`demo/shop-cart` is a small store's cart code with two bugs and three failing tests:

- `subtotal()` starts its loop at `i = 1`, so it skips the first item (Notebook ₹120 × 2).
- `applyDiscount(300, 10)` subtracts `300 × 10` instead of 10%.

Run `npm test` in `demo\shop-cart`: all 3 tests fail.

## Live run (Workbench → Change code, about 25 minutes on this CPU)

Task to paste:

> npm test fails: the cart totals are wrong. Find and fix the bugs in src/cart.js so all tests in test/cart.test.js pass. subtotal must include every item, and applyDiscount takes a percentage (10 means 10%). Only change src/cart.js; do not change the tests.

Click **Run task** and talk through each stage as it lights up:

| Stage | What to say |
|---|---|
| Prepare | Makes an isolated Git worktree on a new branch; your checkout is never touched. |
| Baseline | Runs the project's own tests first and records that they fail. Evidence before changes. |
| Recall | Checks the coding engine works, and pulls relevant facts from local memory of past runs. |
| Plan | The model writes a phased plan; each phase lists the only files it may edit and the test it must satisfy. |
| Edit | Applies each phase as a precise, bounded edit. |
| Checks | Re-runs the tests on the candidate. Must go from failing to passing. |
| Review | A second model pass reviews the diff for regressions. |
| Save outcome | The verified fix and its evidence are kept; the lesson is stored in memory for next time. |

Expected result: `i = 0` and `amount - amount * percent / 100`; 3/3 tests pass.

## If the live run is slow

The CPU model takes about 4 minutes to plan, 4–5 minutes per edit phase, and 2 minutes to review (verified run f1df2a61 on 2 Dec: 11:46 → 12:10, checks passed, review clear). Start the run, explain the stages, then switch to the completed run in **History** to show the diff, test evidence and review, and come back to the live one.

## Other features to show while it runs

- **Project → Overview**: repository intelligence (what the code does, with evidence).
- **Memory**: facts learned from previous runs.
- **Performance**: model call timings and capacity checks.
- **Connections**: local-only model setup; no API keys needed.
- Hosted SaaS foundation (branch `saas/hosted-foundation`): Auth0 sign-in, GitHub App publishing, Postgres with row-level security — built and tested, going live once the domain, Auth0 and GitHub App are configured.
