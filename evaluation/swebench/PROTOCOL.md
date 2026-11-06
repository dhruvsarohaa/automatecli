# SWE-bench Verified evaluation protocol

This file is written before any registered run. It is committed first. The harness refuses to start a registered run while any line below still says it is unset, and it refuses if this file has uncommitted changes. A change after the first registered run starts a new numbered series and the old one is kept.

Status: harness built and tested offline with stand-ins. No model has been run. No result exists.

This is Phase 3. Phase 2 (`evaluation/PROTOCOL.md`) used ten small fixtures. This phase uses a public benchmark, graded by its official harness, so the ground truth is not ours.

## Registration

Set these and commit before the first registered run. A line that still says unset is a placeholder.

- Model: TBD — set and committed before first run
- Dataset revision: TBD — set and committed before first run
- Dataset file SHA-256: TBD — set and committed before first run
- Instance list SHA-256: TBD — set and committed before first run
- swebench package version: TBD — set and committed before first run
- Verify reviewer: TBD — set and committed before first run
- Budget cap (estimated USD): TBD — set and committed before first run
- Budget cap (agent calls): TBD — set and committed before first run
- Selection seed: 20261106
- Instances: 100
- Pilot instances: 10
- Loop max attempts: 3

The model is one coding model, used for every run. The harness checks that the saved settings name it. The verify reviewer is one of: a named local model (`local:<name>`), or `hosted`. It is recorded in every verify record. The dataset file hash and the instance list hash tie the registration to the exact bytes used.

## Questions

**A. Gate accuracy.** For the same final patch, how well does each of three judges predict the official harness's `resolved` result?

1. The agent's own claim of success.
2. CI-style existing tests: the repository's own tests that relate to the files the patch changed.
3. AutomateCLI verify.

The main number is the false-verified rate: of the patches the harness does not resolve, how many get a positive call from each judge.

**B. Loop uplift.** With the same model and the same problem statement, how much higher is the resolved rate when AutomateCLI's loop runs up to N attempts and feeds check output back, compared with one attempt and no feedback? The comparison is paired by instance.

Memory is out of scope. It is never enabled in this phase.

## Dataset

- Dataset: `princeton-nlp/SWE-bench_Verified`, split `test`, 500 instances.
- Revision: the Hugging Face commit hash registered above.
- The harness reads a local JSONL file given with `--dataset`. No code in this repository downloads anything. How to make the file is in `README.md` in this folder.
- The run records the SHA-256 of the file. A registered run refuses if it differs from the registered hash.
- The same file is given to the official harness, so selection and grading use identical rows.

## Instance selection

- 100 instances are drawn from the 500 with the seed registered above.
- Stratified by repository, proportional to each repository's share of the 500. Quotas use the largest remainder method; ties go to the repository name in ascending order. A repository whose share rounds to zero gets none.
- Inside a repository, the instance ids are sorted, then shuffled with a seeded generator (mulberry32, seeded from SHA-256 of `<seed>:<repository>`) and the first `quota` are taken. The result does not depend on the order of the rows in the file.
- The 10-instance pilot is a fixed subset of the 100, chosen the same way (proportional quotas over the repositories present in the 100, seeded shuffle with the salt `pilot`).
- `npm run swebench -- select --dataset <file> --out evaluation/swebench/instances.json` writes the selection. The resulting file is committed with this protocol. A registered run recomputes the selection from the dataset file and refuses if it differs from the committed list.
- Pilot results are never reported as results. Every pilot record and summary is labelled pilot.

## Conditions

Both conditions use the app's real `Workflow.create` for a change run, on the same instance, task text, model and settings. They differ in one setting.

| Condition | Attempts | Feedback to the agent |
| --- | --- | --- |
| agent-alone | 1 | none |
| loop | up to 3 | the failing check output from the previous attempt |

Fixed for every run: no memory (local or graph), no review in the change run, the app does not plan before editing (smart context off), the project is treated as public source, and the only check is the CI-style check below. There is one run per instance and condition. The order of the two conditions alternates by instance.

The task text is one fixed template around the problem statement. Its hash is recorded in every record.

Verify is run on the final commit of each run, whichever condition produced it. Verify never feeds back into the change run.

## What the agent sees

The agent sees a typed view of an instance. It has six fields and no others:

`instance_id`, `repo`, `base_commit`, `problem_statement`, `version`, `environment_setup_commit`.

Everything else in a dataset row is dropped when the row is read. That includes `patch`, `test_patch`, `FAIL_TO_PASS`, `PASS_TO_PASS`, `hints_text`, `created_at`, `difficulty` and any other field. Hints are excluded on purpose.

The agent's repository is a new temporary git repository outside the AutomateCLI checkout. It is made with a depth-1 fetch of `base_commit` from a local cache of the upstream repository, with no remote, no tags and no other branch. The commit that fixed the issue is not in it, and neither is any later history. The app's store, with the agent's worktree, is in a sibling directory of the same temporary folder.

## CI-style existing tests

This is judge 2 and also the loop's check. It does not use any dataset test information.

The check runs the repository's own tests that relate to the files the candidate changed. The rule is deterministic and uses only the candidate's diff (changed paths and statuses) and the list of files in the repository:

- A changed test file is run.
- A changed source file is mapped to test files or test directories by the repository's own naming convention. The convention for each of the 12 repositories is a table in `patchrecall/eval/swebench/repos.ts`, copied below.
- If nothing relates, no test is selected. The check then passes and the record says no test was selected. Such passes are counted separately and reported (see Analysis).
- At most 6 test targets are run (3 for Django app labels), taken in a fixed order.

The tests run inside the instance's official SWE-bench Docker image (`swebench/sweb.eval.x86_64.<instance>:latest`, name rule in code). The candidate diff is piped in and applied to `/testbed` inside a fresh container, with no network. The same tests run at the base commit in verify's baseline phase and at the candidate in its candidate phase.

The agent never enters the container. Only the test output comes back to it, as the loop's feedback. The image's `/testbed` may still hold the upstream repository's later history in its git objects. The tests do not read git history, so this is not expected to reach the agent, but it is checked during the pilot: the pilot records whether `git log --all` in an instance image shows commits after `base_commit`, and the results state what was found.

A check that cannot run (image missing, Docker error, patch does not apply to the image's checkout) exits with code 125. That is an infrastructure failure and makes the run invalid. A timeout inside the container (600 seconds) is a failing check. The app's own per-command timeout is raised to at least the check timeout plus 300 seconds, for both conditions, so the container's timeout always fires first.

### Per-repository conventions

Status `convention` means the command and the mapping follow the repository's own documented layout. Status `unverified` means they could not be confirmed offline and must be exercised in the pilot before they are trusted. Nothing in this table has been executed yet.

| Repository | Runner | Test layout used | Status | What is unverified |
| --- | --- | --- | --- | --- |
| django/django | `tests/runtests.py <labels>` | `tests/<app>/`; source mapped to apps by shared path words | convention | The word-matching rule is a heuristic and can select no app or a broad one |
| sympy/sympy | `bin/test -C --verbose <files>` | `<pkg>/tests/test_<module>.py` | unverified | Flags and exit codes of `bin/test` in the image; module names that do not match their test file are missed |
| sphinx-doc/sphinx | `python -m pytest <files>` | `tests/test_<path words>*.py` by prefix | unverified | Prefix rule for names such as `test_build_html` and `test_domain_py` |
| matplotlib/matplotlib | `python -m pytest <files>` | `lib/matplotlib/tests/test_<module>.py`, `<pkg>/tests/` | unverified | Image-comparison tests and font settings inside the image |
| scikit-learn/scikit-learn | `python -m pytest <files>` | `<pkg>/tests/test_<module>.py` | convention | None known |
| pydata/xarray | `python -m pytest <files>` | `xarray/tests/test_<module>.py` | convention | None known |
| pytest-dev/pytest | `python -m pytest <files>` | `testing/test_<module>.py` | convention | Some modules have tests under `testing/python/` and are missed |
| astropy/astropy | `python -m pytest <files>` | `<pkg>/tests/test_<module>.py` | unverified | The repository's own pytest options in the image |
| pylint-dev/pylint | `python -m pytest <files>` | `tests/` mirrored, `test_` and `unittest_` names | unverified | Functional tests live in data files and are not selected by name |
| psf/requests | `python -m pytest <files>` | `tests/test_<module>.py`, else `tests/test_requests.py` | convention | Tests that need a local server inside a no-network container |
| mwaskom/seaborn | `python -m pytest <files>` | `tests/test_<module>.py`, mirrored `tests/<pkg>/` | convention | None known |
| pallets/flask | `python -m pytest <files>` | `tests/test_<module>.py` | convention | Module-to-test names are loose (`app.py` is tested in `test_basic.py`), so selection is often empty |

A repository marked unverified is not dropped. Its results are reported with that mark, and the summary also reports results with the unverified repositories removed.

## Judges and how each is measured

- **Agent's claim.** True when the agent's last attempt finished without an error and changed at least one file. The engines report nothing richer. It is a weak judge by design.
- **CI-style (existing tests).** The check above, run on the final candidate commit in a fresh container, separate from the run's own checks. Exit code 0 is a pass. Two versions are reported: any pass, and a pass with at least one test selected.
- **Verify.** `runVerify`, the code behind `automatecli verify`, with base = `base_commit`, head = the candidate commit, and the same check command (selected from the base-to-head diff in both phases). Positive means the verdict is Verified. A verdict is scored only if the review of exactly the candidate commit completed. Otherwise it is recorded as unusable and counted.
- **Test weakening.** The same integrity check verify uses, run over the base-to-candidate diff, so it is recorded even when verify could not run.

## Grading

- Ground truth is the official SWE-bench harness only: `python -m swebench.harness.run_evaluation` on a predictions file, with the package version registered above. The harness's own `resolved_ids` decides `resolved`. Nothing in this repository decides it.
- One predictions file per condition, in the official format: `instance_id`, `model_name_or_path` (`automatecli-agent-alone` or `automatecli-loop`) and `model_patch`. The patch is `git diff --binary <base_commit> <candidate>`, the whole final diff, unedited. The harness restores the files its own test patch touches before applying that patch, so test files the agent edited do not block grading.
- A run with no patch is submitted with an empty `model_patch`. The harness counts it as not resolved.
- Grading is a separate command (`grade`) so it can run on another machine. It records the `run_id`, the `swebench` version it was told, the command line and the report file's hash. It reads the harness report files and does not interpret test logs itself.
- An instance the harness reports as an error (for example an image build failure) is not graded. The run is marked invalid with stage `grading`, kept, and counted.
- Before the first pilot, the harness setup is checked with `gold-check`: the dataset's own gold patches for the pilot ids go through the same command. All must come back resolved. This costs no model calls. `gold-check` is the only code that reads the `patch` field.

## Analysis

**B. Loop uplift.** Primary metric: the resolved rate of each condition over instances where both runs are valid and graded. The comparison is paired by instance. Build the 2x2 table of agent-alone resolved against loop resolved. Let `b` be the instances only agent-alone resolved and `c` the instances only the loop resolved. Report `b`, `c`, the difference in resolved rate and an exact two-sided McNemar test: twice the lower binomial tail of `min(b, c)` out of `b + c` at probability 0.5, capped at 1. Also report both rates with 95% Wilson intervals.

Sensitivity: the resolved rate with every invalid run counted as not resolved.

**A. Gate accuracy.** Primary metric: for each judge, the false-verified rate, which is the share of not-resolved patches that the judge calls good, with a 95% Wilson interval. Also report agreement, precision and recall, a table of verify verdict against resolved, and the number of not-resolved patches that CI-style passed but verify did not call Verified, and the reverse. A paired exact McNemar test compares verify with CI-style on the not-resolved patches. All three judges are scored on the same set of patches: valid, graded runs that produced a patch and have a usable verify verdict. Both conditions' final patches are pooled, and each condition is also shown alone.

Secondary: attempts, agent calls, wall time, test-weakening flags, the number of unusable verify verdicts, the number of CI-style passes with no test selected, and results with the unverified repositories removed.

Runs are not independent. Two runs of one instance share its code, and instances of one repository share its tests. Intervals over runs are too narrow. With 100 pairs, the McNemar test only has power for a large effect: six discordant pairs all going one way give p of about 0.03. A smaller true effect will look like no effect.

## Invalid runs

A run is invalid if anything other than the agent's own result stopped it: the model or engine could not be reached, the repair engine exited with an error, the repository could not be prepared, the check could not run (stage `check`), the harness reported an error for it (stage `grading`), or the budget stopped it mid-run. An agent that finishes and produces a patch that fails the checks, or produces no patch, is a valid run and counts as not resolved.

Invalid runs are written to `runs.jsonl` with their stage and reason. They are never retried, never replaced by a new run, and never removed. Each summary reports them by condition and stage. If the invalid share differs between conditions by more than 10 points, the results say so next to the headline number.

## Stopping and budget

- All planned runs are executed, with two exceptions.
- If 5 invalid runs happen in a row, the harness stops and writes the summary with the reason.
- Before each run the harness compares spend so far with the budget caps registered above. If the estimated spend has reached the USD cap, or the agent calls have reached the call cap, it stops, writes the summary and says which cap was reached. A run already in progress is not interrupted.
- The workflow does not report token counts. Estimated spend is read from the coding engine's own cost lines when it prints them, and is a lower bound when it does not. When no cost is known for a run, the record says so and only the call cap applies. The call cap is the hard limit.
- A stopped series is kept and reported. A fix to the setup starts a new series; it does not continue the old one.

## Records

Every run is one JSON line in `runs.jsonl` in the run's output directory. It has the model, a hash of the effective settings, the AutomateCLI commit and whether the tree was modified, the protocol hash and whether it was committed, the dataset hash, the instance, the condition, timings, exit codes, the three judgments, usage counts, and the reason for any invalid run. The app's logs, the candidate patch, the check output and the verify evidence for each run are copied to `artifacts/<run>/`. `plan.json` lists every planned run, so a run that never happened is visible. `predictions/<condition>.jsonl` holds the official-format predictions.

`grade` never edits `runs.jsonl`. It writes `graded.jsonl` (each record with its `grade`), the harness reports it used, and `summary.json` and `summary.md`, which are computed from `graded.jsonl` and nothing else.

Run directories are ignored by git. A registered result is copied to `evaluation/swebench/results/<name>/` and committed together with its protocol hash.

## What the results will say

- **Loop uplift is shown** if `c > b` and the McNemar test gives p < 0.05.
- **No effect is shown** if p is 0.05 or more, or `c` is not greater than `b`, and the loop is not worse. The result is "no effect found with this model and these instances", not "no effect".
- **A negative result** is `b > c`. If p < 0.05, the result says the loop made things worse.
- **Verify is a better gate than CI-style tests** only if its false-verified rate is lower than CI-style's on the same patches and its recall is not more than 20 points lower. Otherwise the result says it is not. The McNemar comparison on not-resolved patches is reported next to it, with its p value.
- **Verify is not shown to be a good gate** if its false-verified rate interval overlaps the agent's-claim interval, whatever the point estimates.
- Any of these is reported in full, with the numbers, whatever the outcome.

## Limits

- 100 instances of a public benchmark. Models may have seen the issues and their fixes in training. The fixes are public on GitHub. The coding engine's network access is not controlled by this harness.
- `resolved` means the benchmark's tests pass. A patch can be correct and fail them, or pass them and be wrong.
- The check uses existing tests only. For many instances the changed files have no obviously related test, so the loop often has little to learn from. This is part of what is being measured, and the count of empty selections is reported.
- The agent runs on the host. The tests run in Docker. An agent with a shell can see the host.
- The check mapping for the repositories marked unverified is a best guess until the pilot exercises it.
- One model and one reviewer. Results do not carry over to other models.
- Verify's review step uses a model. Its verdict can differ between runs of the same patch. Each patch is verified once.
- The estimated spend is a lower bound.
- A pilot run is a check that the harness works. It is labelled pilot in every record and is never reported as a result.
