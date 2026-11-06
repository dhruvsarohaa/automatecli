# Changelog

All notable changes to AutomateCLI are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0.0, anything can change between minor versions.

## 0.1.0 - Unreleased

The first public version. It is a working prototype for trusted, single-user local use, not a hosted or multi-user service. This entry lists what exists in the repository; nothing in it has been published or tagged yet.

### Added

- **Verify any patch.** `verify` judges a branch, tag or commit made by any agent or person. It validates and resolves the head and base once, runs your configured checks at both commits in its own worktree, flags deleted or renamed test files and removed assertions, and requires a review of exactly the head commit. The verdict is Verified, Needs attention or Blocked, with reasons, and every finished run writes `evidence.json` and a paste-ready `evidence.md` that record both commit SHAs and the SHA-256 of the diff.
- **Verify CLI.** `npm run verify -- --repo <path> --head <ref>` with `--base`, `--check`, `--out`, `--json` and `--keep-worktree`. Exit codes are 0 for verified, 1 for needs attention, 2 for blocked and 3 for a usage or runtime error. The CLI keeps its own run store and never writes the app's saved state.
- **Reviewer options for verify.** `--reviewer local --review-model <name>` reviews with a model on this machine, under a local-only project policy, over a loopback endpoint only. `--reviewer hosted` sends the diff to the hosted reviewer saved in the app, for that run only, scoped to the changed files. The evidence records the reviewer's kind, engine, model and endpoint host, never a full URL or a key.
- **Verify in the workspace.** A "Verify branch" mode in the workbench shows the verdict and reasons, both commits, the checks at base and head, test-integrity flags, the reviewer and where the diff went, with links to the evidence files. `POST /api/runs/verify` and `GET /api/runs/:id/evidence.{json,md}` back it.
- **Workbench.** Runs a coding engine (Aider, a supported signed-in account CLI or the built-in structured fixer) in a separate Git worktree with baseline checks, candidate checks, bounded repair attempts and a review that must name the exact candidate commit. Nothing is pushed or merged. Outcomes are journaled locally.
- **Ways to connect a project.** A GitHub HTTPS URL, a local Git repository, or a folder without Git, which is copied into a managed snapshot. Checks can run on the host or in Docker with dropped capabilities.
- **Evaluation harness.** `npm run eval` drives the app's real workflow on fixtures under two conditions (one attempt, or the feedback loop) and judges the final commit three ways: the agent's own claim, the visible tests and verify. It scores with a hidden test in a separate clean checkout and records every run, including invalid ones. `npm run eval:fixtures` reports which fixtures can tell a fix from no fix without a model. A written protocol registers the questions, conditions and stopping rules before any run, and the harness refuses a registered run while the protocol has placeholders.
- **SWE-bench Verified tooling.** `npm run swebench -- select | run | grade | gold-check`, with a registered protocol: 100 seeded instances stratified by repository, leak controls so the agent never sees the gold patch, tests or hints, and grading only by the official SWE-bench harness. It is built and tested with stand-ins. No model has been run on it.
- **Demo recorder.** `npm run demo:record` records a walkthrough of a real verify run against a throwaway repository whose agent branch goes green by deleting a test. It needs Playwright, which is not a dependency, and no model.
- **Landing page benchmark slot.** `src/lib/benchmark-results.ts` is `null`, so the landing page shows nothing from it until real numbers are added.
- **Project files.** Apache-2.0 license, a contributing guide, issue and pull request templates, this changelog and a release checklist in `docs/RELEASE.md`.
- **Continuous integration.** GitHub Actions runs typecheck, tests and build on Ubuntu and Windows.

### Changed

- The README and landing page lead with evidence. Memory recall and the learning pipeline are marked experimental, and the earlier 12-fixture experiment is marked superseded, with the reasons it cannot count as evidence.
- The learning pipeline moved to `patchrecall/experimental/learning/`.

### Security

- Every response sends `X-Frame-Options: DENY`, a `frame-ancestors 'none'` content security policy and `nosniff`.
- The API refuses requests a browser marks cross-site or same-site, so a page on another origin cannot trigger indexing or a GitHub refresh.
- Coding, memory and embedding endpoints must be HTTPS or plain HTTP on loopback, so provider keys never travel unencrypted.
- The server binds `127.0.0.1` only and requires its exact `Host` and `Origin`. Credentials are stripped from the setup and check environment, and each engine gets only the keys it needs.
- Refs given to verify are validated before Git sees them, so an option or range cannot be smuggled in through a branch name.

### Known limits

- No benchmark has been run, so there is no measured evidence yet that verify's verdict agrees with hidden tests or that the feedback loop beats a single attempt.
- Memory recall has not been shown to improve results, and no fine-tuned weights exist.
- The test-integrity scan is a heuristic and can miss a test weakened in other ways.
- Host mode separates worktrees but does not isolate processes. Connect only repositories you trust.
