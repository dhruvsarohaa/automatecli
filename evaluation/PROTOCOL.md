# Evaluation protocol

This file is written before any registered run. It is committed first. The harness refuses to start a registered run while any line below still says it is unset, and it refuses if this file has uncommitted changes. A change after the first registered run starts a new numbered series and the old one is kept.

Status: harness built, no results yet.

## Registration

Set these and commit before the first registered run.

- Model: TBD — set and committed before first run
- Repeats per fixture and condition: TBD — set and committed before first run
- Verify reviewer: TBD — set and committed before first run
- Loop max attempts: 3

The model is one coding model, used for every run. The harness checks that the saved settings name it. The verify reviewer is one of: a named local model, or the hosted reviewer. It is recorded in every verify record.

## Questions

**A. Gate accuracy.** When AutomateCLI verify says Verified, Needs attention or Blocked about a patch, how often does that agree with the hidden tests? Three judges look at the same final patch:

1. The agent's own claim of success.
2. The visible tests only, as a CI job would run them.
3. AutomateCLI verify.

The main number is the false-verified rate: of the patches that fail the hidden tests, how many get a positive call from each judge.

**B. Loop uplift.** Using the same model and the same task text, how much higher is the hidden-test pass rate when AutomateCLI's loop runs up to N attempts and feeds the check output back, compared with one attempt and no feedback?

Memory is out of scope. It is experimental and belongs to a later phase. The `memory` field in the old fixture metadata is never read into a run and never reaches an agent.

## Fixtures

The fixtures are the folders in `evaluation/fixtures/<id>/`. Each has a buggy `src/`, a visible test `test/test.mjs`, a hidden test `test/hidden.test.mjs`, a task in `metadata.json`, and a `package.json`.

What an agent sees is written fresh for each run by `patchrecall/eval/fixtures.ts`. It is exactly this: `src/` with whole-line `// BUG:` comments removed, the visible test, a `package.json` with one script (`test`), and `TASK.md` holding the task. Nothing else is copied.

A fixture is usable only if its hidden test fails on the unmodified starting code. A hidden test that already passes cannot tell a fix from no fix. The harness checks this at the start of every run (`npm run eval:fixtures` checks it on demand), drops any fixture that fails the check, and lists it in the summary. At the time of writing, `fixture-11-retry-predicate` and `fixture-12-event-emitter` fail the check, so 10 fixtures remain. The hidden tests are not edited to rescue them. If they are rewritten, that is a change to this protocol.

## Conditions

Both conditions use the app's real `Workflow.create` for a change run, on the same fixture, task text, model and settings. They differ in one setting.

| Condition | Attempts | Feedback to the agent |
| --- | --- | --- |
| agent-alone | 1 | none |
| loop | up to 3 | the failing check output from the previous attempt |

Fixed for every run: no memory (local or graph), no review in the change run, the app does not plan before editing (smart context off), the visible test is the only check, and the project is treated as public source so the hosted model may be used.

Verify is run after the change run on the final commit, whichever condition produced it. Verify never feeds back into the change run.

## How each measurement is obtained

- **Agent's claim.** True when the agent's last attempt finished without an error and changed at least one file. The coding engines report nothing richer than that. It is a weak judge by design, because it is what a user sees when an agent says it is done.
- **Visible tests (CI).** The candidate commit is cloned into a fresh directory. The candidate's own `test/test.mjs` is run with `node --test`. Exit code 0 is a pass. If the agent deleted or rewrote the test, that is what CI would run.
- **Verify.** `runVerify`, the code behind `automatecli verify`, with base = the fixture commit, head = the candidate commit, and the visible test as the only check. The verdict is Verified, Needs attention or Blocked. A verdict is scored only if the review of exactly the candidate commit completed. Otherwise the verdict is recorded as unusable and counted, not scored.
- **Hidden tests (ground truth).** After the agent has finished, the hidden test is copied into the fresh checkout of the candidate commit and run with `node --test`. Exit code 0 is a pass.
- **Test weakening.** The same integrity check verify uses, run over the base-to-candidate diff, so it is recorded even when verify could not run.
- **Attempts and wall time.** Attempts come from the run. Wall time is the whole run, including checks, scoring and verify.

## Leak controls

- The agent's repository is a new temporary git repository outside the AutomateCLI checkout. It contains only the files listed above.
- The app's store, with the agent's worktree, is in a sibling directory of the same temporary folder. No path the agent works in contains the hidden test.
- Hidden tests stay in `evaluation/fixtures/<id>/test/hidden.test.mjs`. Only `patchrecall/eval/score.ts` reads them, after the agent has finished.
- Scoring clones the candidate commit into a fresh directory and copies the hidden test there. It is never copied into the agent's worktree or the project's working tree, and never committed.
- After the agent finishes, and before the hidden test is copied in, the scorer searches the candidate tree, the agent's worktree and the run's logs for any file named like the hidden test, any hidden-test line of 40 or more characters that was not already in the agent's files, and any sentence of the old memory text. A hit makes the run invalid with the stage `leak`.
- This does not stop an agent that can run shell commands from searching the whole disk. The search above would catch most uses of what it found, but not all. It is a limit of this design, and the engines used in registered runs are listed in the results.
- Account CLIs (coding agents that run on a personal subscription with full shell access) are refused by the harness unless `--allow-account-cli` is passed, and a registered run that uses one says so next to its results.

## Analysis

Primary metric for B: the hidden-test pass rate of each condition over valid runs. The comparison is paired by fixture. For each fixture, the loop rate minus the agent-alone rate. Report the mean difference, the number of fixtures where the loop is better, worse and tied, and an exact two-sided sign test over the fixtures that are not tied.

Primary metric for A: for each judge, the false-positive rate on patches that fail the hidden tests, with a 95% Wilson interval. Also report agreement, precision and recall, a table of verify verdict against hidden result, and the patches that the visible tests passed and verify did not call Verified, and the reverse. All three judges are scored on the same set of patches: valid runs that produced a patch and have a usable verify verdict.

Secondary: attempts, wall time, count of test-weakening flags, and the count of unusable verify verdicts.

Sensitivity: the hidden pass rate with every invalid run counted as a failure.

Runs are not independent: the repeats of one fixture share its code. Intervals over runs are therefore too narrow. The fixture-level comparison is the one to rely on.

## Repeats and order

Every usable fixture runs under both conditions for the number of repeats registered above. Repeats are the outer loop, and the order of the two conditions alternates, so a run that stops early still has complete early repeats and neither condition always goes first. Runs go one at a time.

## Invalid runs

A run is invalid if anything other than the agent's own result stopped it: the model or engine could not be reached, the repair engine exited with an error, setup or a check could not complete, scoring failed, or a leak was found. An agent that finishes and produces a patch that fails the visible tests, or produces no patch, is a valid run and counts as a failure.

Invalid runs are written to `runs.jsonl` with their stage and reason. They are never retried, never replaced by a new run, and never removed. Each summary reports them by condition and stage. If the invalid share differs between conditions by more than 10 points, the results say so next to the headline number.

## Stopping

All planned runs are executed, with one exception. If 5 invalid runs happen in a row, the harness stops and writes the summary with the reason. The stopped series is kept and reported. A fix to the setup starts a new series; it does not continue the old one.

## Records

Every run is one JSON line in `evaluation/runs/<timestamp>/runs.jsonl`. It has the model, a hash of the effective settings, the AutomateCLI commit and whether the tree was modified, the protocol hash and whether it was committed, the fixture, the condition, the repeat, timings, exit codes, all four judgments, and the reason for any invalid run. The app's logs, the candidate patch and the verify evidence for each run are copied to `artifacts/<run>/`. `plan.json` lists every planned run, so a run that never happened is visible. `summary.json` and `summary.md` are computed from `runs.jsonl` and nothing else.

Run directories are ignored by git. A registered result is copied to `evaluation/results/<name>/` and committed together with its protocol hash.

## What the results will say

- **Loop uplift is shown** if the loop's mean paired difference is above zero and the sign test gives p < 0.05.
- **No effect is shown** if the difference is not above zero with p < 0.05 and is not below zero. The result is "no effect found with this model and these fixtures", not "no effect".
- **A negative result** is a mean paired difference below zero. If p < 0.05, the result says the loop made things worse.
- **Verify is a better gate than the visible tests** only if its false-positive rate is lower than the visible tests' rate on the same patches, and its recall is not more than 20 points lower. Otherwise the result says it is not.
- Any of these is reported in full, with the numbers, whatever the outcome.

## Limits

- Ten small fixtures with one known bug each. They say nothing about large repositories.
- One model and one reviewer. Results do not carry over to other models.
- The hidden tests are the only truth. A patch can be correct and still fail a hidden test, and the reverse.
- Verify's review step uses a model. Its verdict can differ between runs of the same patch. Each patch is verified once.
- A pilot run is a check that the harness works. It is labelled pilot in every record and is never reported as a result.
