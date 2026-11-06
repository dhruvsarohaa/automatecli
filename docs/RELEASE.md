# Releasing v0.1.0

This lists what is left before v0.1.0 can be published. Nothing here has been done: no tag exists and nothing has been pushed.

## Before tagging

- [ ] Decide whether v0.1.0 ships before or after the first benchmark result. The changelog and README are honest about an unmeasured benchmark, so either is fine, but pick on purpose.
- [ ] If a registered SWE-bench run has completed, copy its result to `evaluation/results/` and fill in `patchrecall/src/lib/benchmark-results.ts` with the numbers from its `summary.json`, exactly. Replace the "Benchmark: not measured yet" line in the README top with the same number and a link to the result. If there is no run, leave both as they are.
- [ ] Record the demo: `npm install --no-save playwright`, `npx playwright install chromium`, `npm run build`, then `npm run demo:record` from `patchrecall/`. Watch `docs/demo/demo.webm`. The script makes `docs/demo/demo.gif` itself when ffmpeg is installed and otherwise prints the ffmpeg command to run later. Then uncomment the image line in the README top. Use `--reviewer local --review-model <name>` if you want the review step to show a real local review instead of "skipped".
- [ ] Retake the screenshots in `docs/images/` if the landing page or workflow section changed.
- [ ] Read the README once as a stranger: every claim should be something the code enforces or a test exercises.
- [ ] Update the test count in the README Testing section to match `npm test`.
- [ ] Set the version in `patchrecall/package.json` (it is already `0.1.0`) and in `patchrecall/package-lock.json` if it differs.
- [ ] Move the `0.1.0 - Unreleased` heading in `CHANGELOG.md` to the release date (`## 0.1.0 - YYYY-MM-DD`), and add a `[0.1.0]` compare link at the bottom once the repository URL is known.
- [ ] Run from a clean clone, in `patchrecall/`: `npm ci`, `npm run typecheck`, `npm test`, `npm run build`. Do this on Windows and on Linux or macOS, or let the CI matrix do it.
- [ ] Confirm CI is green on the commit you will tag.
- [ ] Check the repository for secrets and private data before making it public: `git log -p` for keys, and the contents of any committed audit or output folders.
- [ ] Confirm `LICENSE` is Apache-2.0 and `patchrecall/THIRD_PARTY_NOTICES.md` is current.

## Tag and publish

```bash
git tag -a v0.1.0 -m "AutomateCLI v0.1.0"
git push origin v0.1.0
```

- [ ] Create a GitHub release from the tag. Use the `0.1.0` section of `CHANGELOG.md` as the notes, and mark it as a pre-release while the benchmark is unmeasured.
- [ ] Attach `docs/demo/demo.gif` or link the recording if you made one.

## Repository settings

These are set on GitHub by the repository owner, not by a commit.

- [ ] Description: "Judge any coding agent's patch with your own checks, a test-integrity scan and a commit-bound review. Local, evidence first."
- [ ] Topics: `ai-agents`, `code-review`, `developer-tools`, `swe-bench`, `llm`. Optional extras: `coding-agents`, `git-worktree`, `local-first`, `verification`.
- [ ] Social preview image: `docs/images/landing.png` or a frame from the demo.
- [ ] Enable private vulnerability reporting under Security, so `CONTRIBUTING.md`'s "contact the maintainer privately" has a place to point.
- [ ] Turn on branch protection for `main` and require the CI checks.
- [ ] Decide whether to enable Discussions. The issue template config disables blank issues.

## After release

- [ ] Start a new `## [Unreleased]` section at the top of `CHANGELOG.md`.
- [ ] Open issues for the known limits listed in the changelog, so they are tracked in public.
