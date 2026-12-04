# Audit 01: Workflow engine

Scope: `server/workflow.ts`, `phase-execution.ts`, `run-recovery.ts`, `verification.ts`, `verify.ts`, `verify-integrity.ts`, `check-strength.ts`, `failure-classifier.ts`, `retry.ts`, `run-metrics.ts` and related. Line numbers refer to the code before these changes. Fix commits are on branch `worktree-agent-aad02bf72b778b4fc`; "Fixed in" names the commit subject.

## P1

### 1. A check script can swallow every failure and still count as a real test
`server/check-strength.ts:41` (`scriptNoOp`). Input: configured check `sh -c "npm test || true"` or `sh -c "npm test; echo done"`. Only scripts made entirely of no-op statements were weak, so these exited 0 whatever the tests did and could make a candidate Verified.
Fixed in 7e75a95. `set -e` scripts and `&&` chains are not flagged.

### 2. A patch could silence a test by commenting its assertions out
`server/verify-integrity.ts:59`. Input: `-expect(x).toBe(1);` / `+// expect(x).toBe(1);`. The commented line still matched the assertion pattern, so removed and added counts were equal and nothing was flagged.
Fixed in 7e75a95 (comment lines are not counted on either side). The same commit adds more test-path conventions (`_test.py`, `_spec.rb`, `spec/**.rb|js|ts`, `*Tests.cs`, `*Test.kt`, ...) and skip controls (`test.fixme`, `pytest.skip(`, `skipTest(`, `#[ignore]`).

### 3. The candidate commit ran the user's hooks and signing setup
`server/workflow.ts:889` (`git commit` in `cycle`). Input: a repository with a `pre-commit` hook that exits 1 (or rewrites files), or `commit.gpgsign=true` with a key that needs a prompt. The recorded candidate commit failed, or waited on a prompt, so a good repair was blocked or hung. A hook that rewrote files would also have changed the candidate after its identity was captured.
Fixed in 5a4e623 (`--no-verify`, `commit.gpgsign=false`, `core.hooksPath` pointing at an empty directory).

### 4. A failing event sink could end the server process
`server/workflow.ts:578-582` (`launch` catch block) and `server/workflow.ts:618` (`onOutput: void this.event(...)`). Input: `ports.events.append` rejects (full disk) while a run is failing, or while an engine streams output. The task promise stored in `activeTasks` rejected with nobody awaiting it, and the fire-and-forget event rejected unhandled; either ends a Node process.
Fixed in 5a4e623 (status is set first, recording is wrapped, output writes are caught).

## P2

### 5. Cancelling a completed run relabelled it "cancelled"
`server/workflow.ts:951`. `action(run, "cancel")` set `status = "cancelled"` for any run, including `completed`, and logged "Stopped by you". Fixed in 5a4e623: a run with no active controller that is already completed or cancelled is left alone.

### 6. Restart recovery discarded the evidence of runs that had ended on their own
`server/workflow.ts:282-283`. Every restart ran `invalidateRecoveryEvidence` and deleted `phaseResume` on every blocked, cancelled or failed run, wiping the recorded checks and review of a run that had simply ended (for example "Validation still fails at the attempt limit", or one the user stopped). It now applies only to runs that were executing at the stop (status `running`, or `blocked` with the "application stopped" message `Store.load` writes); resuming any run still invalidates its evidence at resume time.
Secondary hardening: `recoverInterrupted` now also settles `running` phases and `building` implementation phases itself and closes `running` phase receipts for journal-less runs, so it no longer depends on `Store.load` having done so first (`Store.load` does this at normal startup, so the effect is limited to direct callers). Fixed in 5a4e623 and the follow-up commit.

### 7. Model timing history could fail the model request
`server/workflow.ts:160-172` (`modelCall`). A non-ENOENT read or write error on `model-calls.jsonl` rejected the telemetry hook, failing the model request, and a rejected write also poisoned the write chain for later calls. Fixed in 5a4e623: best effort with a warning.

### 8. Binary-diff hash ignored cancellation
`server/verify.ts:48`. `diffSha256` spawned `git diff --binary` (up to 512 MiB) with no signal, so a stopped verify run kept a Git process reading. Fixed in 5a4e623: the run's signal is passed to the process.

### 9. A baseline recorded on another commit could back a Verify verdict
`server/verification.ts:58` (`verifyVerdict`). A baseline check whose recorded `commitSha` differed from `run.baseSha` was compared with the candidate as if it were the base. Fixed in 4fcb629: the verdict is `blocked`. Older records with no commit on the check are unchanged.
The same rule is not enforced in `candidateEligibility`; see Cross-area proposals.

### 10. Failure classification
`server/failure-classifier.ts:22`. "The model returned 504 lines" was classed `network`; "The previous server process stopped" and "Worktree setup failed" were `unknown`. Fixed in 4fcb629, with tests.

## P3 and deferred

### 11. Ignored build output carries from baseline to candidate
`server/workflow.ts:505` (generated excludes) and `verifySteps`. Baseline checks run in the same worktree as candidate checks; untracked, excluded outputs (`dist/`, `build/`, `target/`) from the baseline remain when the candidate is checked, so a candidate check that reads stale output could pass for the wrong reason. Deferred: cleaning ignored files would also remove installed dependencies that setup does not reinstall in the change flow, so it needs a setup-aware design. Untracked, non-excluded files are already caught (the baseline `durable` identity comparison and the post-check status test).

### 12. No flaky-check detection
A baseline check that fails once and a candidate that passes it are reported as an improvement. Deferred: needs a policy for reruns (cost, output retention, how a flake changes the verdict) and a type addition on `CheckResult`.

### 13. Startup recovery hashes every ended run
`server/workflow.ts:260`. `recoverInterrupted` computes a candidate identity (up to 256 MiB per run) for every blocked, cancelled or failed run on each start. Deferred: a persisted decision could be reused when the journal and worktree are unchanged; behaviour risk outweighs the startup cost today.

### 14. `workflow.ts` size
About 1,050 lines. Extracting the check runner and the phase prompt builder is straightforward but low risk-reduction compared with the fixes above, and the existing tests only pin behaviour through full runs. Deferred.

### 15. `identity()` is not abortable
`server/phase-execution.ts:78`. Hashing a large worktree continues after cancellation until it finishes. It runs inside `scope.wait` for phases, so the run stops promptly, but the work still completes. Deferred.

## Cross-area proposals

1. `tests/contribution.test.ts:12` and `tests/contribution-policy.test.ts:120`: the fixture baseline check has `commitSha` equal to the candidate's (`check(1)` uses `"c".repeat(40)`), while `baseSha` is `"b".repeat(40)`. Giving the baseline check `commitSha: "b".repeat(40)` would let `candidateEligibility` (in `server/verification.ts`, owned here) add a `baseline_identity` blocker (`run.baseSha && run.baseline?.checks.some(c => c.commitSha && c.commitSha !== run.baseSha)`). I tried it; six publication tests failed only because of that fixture, so I did not ship it.
2. `server/engines/*` (repair engines): none of them should run `git commit` in the worktree; the workflow now also bypasses hooks for its own commit, but an engine that commits would still hit them.
3. `src/` (UI): `EligibilityBlocker` has no consumers today; if the `baseline_identity` blocker is added, the blocker list needs a label.

## Tests added
`tests/check-strength.test.ts` (2 new), `tests/workflow-engine-integrity.test.ts` (3), `tests/workflow-engine-classifier.test.ts` (2), `tests/workflow-engine-verdict.test.ts` (2), `tests/workflow-engine-run.test.ts` (4 full-run tests; all four fail on the code before these changes).
