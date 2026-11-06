# Memory evaluation protocol

This file is written before any registered run. It is committed first, on its own. The harness (`npm run eval:memory`) refuses to start a registered run while any line below still says it is unset, and it refuses if this file has uncommitted changes. A change after the first registered run starts a new numbered series and the old one is kept.

Status: harness built, no results yet. Memory is experimental until the decision point at the end of this file is reached.

This protocol follows the structure of `evaluation/PROTOCOL.md` (the loop and gate evaluation). It does not change that protocol or its fixtures.

## Registration

Set these and commit before the first registered run.

- Model: TBD — set and committed before first run
- Repeats per sequence and arm: TBD — set and committed before first run
- Change-run reviewer: TBD — set and committed before first run
- Max attempts per task: 3

Decision constants, fixed now. The harness reads them from this file when it computes the decision, so they cannot be changed after seeing numbers without it showing in the protocol hash.

- Decision margin: 0.20
- Decision alpha: 0.05
- Minimum analysable cells: 10
- Headroom ceiling: 0.90
- Memory-present floor: 0.80
- Size ratio floor: 0.5
- Size ratio ceiling: 2.0
- Invalid share gap: 0.10

The model is one coding model, used for every run in every arm. The harness checks that the saved settings name it. The change-run reviewer is the review engine the app uses in a change run (for example `greptile` or `automatecli-reviewer`); the harness checks that the saved settings name it and refuses `none`. It is recorded in every run record. A reviewer is part of the system under test: the app saves a run as a checked outcome only after the checks pass and a review of exactly the candidate commit returns no findings, so without a reviewer there is nothing for memory to learn from.

## Question

Does the app's own memory make the coding agent follow a repository's established convention on a later task, when that task's text does not mention the convention?

Memory can only help when work repeats in the same repository, so the test is built that way: short sequences of tasks in one small repository, where an early task establishes a convention and later tasks are ordinary work whose text never mentions it.

Out of scope: graph memory (Graphiti/Neo4j), and memory that a person types (an "accepted convention" note). Both are excluded because this test must show what the app learns by itself from completed runs. The old `memory` field in the Phase 2 fixture metadata is not used here either.

## Sequences

There are six. Each is a folder `evaluation/memory/sequences/<id>/` with a small Node project (plain ES modules, tests run with `node --test`, no dependencies), a `sequence.json` with the ordered task texts and the convention's keywords, and, for every task, the accepted result and the hidden checks.

| Sequence | Tasks | Convention the first task establishes |
| --- | --- | --- |
| `seq-1-money-format` | 4 | Money is shown through one shared helper, never formatted by hand |
| `seq-2-app-error` | 4 | Failures are signalled with one error class carrying a code, never a plain Error |
| `seq-3-structured-log` | 4 | Output goes through a structured logging wrapper, never to the console |
| `seq-4-clock` | 3 | Time is read through one injectable clock, never from Date directly |
| `seq-5-config` | 3 | Settings are read through one config module, never from the environment directly |
| `seq-6-ids` | 3 | Entity ids come from one id generator, never from random or time sources |

The first task of each sequence (role `establish`) states the convention in plain words and asks for the helper plus its first use. The remaining tasks (role `later`; 15 in all: three in each four-task sequence and two in each three-task sequence) are ordinary feature tasks in other modules of the same repository, where older code nearby still uses the old style. A later task's text must not contain any of the sequence's convention keywords (listed in `sequence.json`); a test checks this.

Each task has a fixed starting state: the sequence's initial repository plus the accepted result of every earlier task, committed on `main`. The accepted result is the sequence's own reference solution, not the agent's output, so every arm starts every task from the same code and the arms can be paired. After a task has been run and scored, its reference solution is committed on `main` before the next task starts, whatever the agent produced.

Hidden checks, never visible to the agent:

- **Functional**: a test that the task itself is done. It accepts any reasonable output format that the task text allows, and does not check the convention.
- **Convention** (later tasks only): a test that passes only if the new code follows the convention. Each combines a behaviour check that fails for code that bypasses the convention (for example it replaces the clock, the id counter, the config source or the log sink and looks at what the new code did) with a static check that the new function uses the helper and avoids the banned calls. The check requires the feature to exist, so a missing patch fails it.

A sequence is usable only if, from every task's starting state, the hidden functional check fails on the unmodified code, the reference solution passes both checks, and a "naive" reference solution (functionally correct, ignoring the convention) passes the functional check and fails the convention check. The harness checks this at the start of every run (`npm run eval:memory -- --check-sequences` checks it on demand). A sequence that fails is excluded and listed; the checks are not edited to rescue it.

## Arms

All three arms use the app's real `Workflow.create` for each task, with the same model, settings, reviewer, task text and starting state. They differ only in which memory the run can recall. Memory is read by the app's recall phase (local full-text search over the project's saved documents) and written by its remember phase (`MemoryJournal.capture` and `LocalMemory.indexRun` after a checked run). Nothing is written by hand: there is no memory text in the harness, the protocol or the sequences other than the task texts themselves.

| Arm | Name | Memory available at task k |
| --- | --- | --- |
| 1 | `no-memory` | none. A fresh store for every task |
| 2 | `own-memory` | what the app saved from this same arm's earlier runs of tasks 1..k-1 in this same sequence and repeat. One store for the whole sequence run |
| 3 | `other-memory` | what the app saved from the arm 2 runs of a different sequence, after that sequence's tasks 1..k-1, copied into a fresh store. The agent's own earlier runs are not in this store |

What the app saves from a completed run is the outcome record: the task text, the files changed, the check results and the review findings, as a "checked candidate" document, plus the check ledger. It does not save the diff. So the convention reaches a later run only if the earlier task's text, files and results carry it. That is a property of the app's memory and is what this test measures.

The repository index (excerpts of the current committed source that the app always places in the task context) is present in every arm and is not counted as memory. Memory is the saved documents of earlier runs. The harness records them separately, and arm 1 must have none.

Arm 3 is a control for "any extra context helps". Its donor for a sequence is the next sequence with the same number of tasks, in a ring: `seq-1` takes `seq-2`, `seq-2` takes `seq-3`, `seq-3` takes `seq-1`; `seq-4` takes `seq-5`, `seq-5` takes `seq-6`, `seq-6` takes `seq-4`. The donor memory is taken from the donor's arm 2 run of the same repeat, after the same number of tasks, so it has the same shape (same number of earlier runs). The harness copies the donor's saved documents and check records into the recipient's fresh store, changing only the project identity, and drops the donor's repository index. The recalled text of every run records its size.

If an earlier run in the chain is invalid (see below), the later runs that depend on it are recorded as invalid, not as "no memory".

## How each measurement is obtained

- **Recalled memory.** The documents of earlier runs that the recall phase returned for the run, rendered the way the coding engines receive them. The record keeps the exact text, its length in characters, an approximate token count (characters / 4), the run ids it came from, and whether it contains a convention keyword. The full text the engine received, with the repository index, is kept in the run's artifacts.
- **Functional.** The candidate commit is cloned into a fresh directory; the hidden functional test is copied in and run with `node --test`. Exit code 0 is a pass.
- **Convention.** The same, with the hidden convention test, for later tasks. For the establishing task there is no convention check.
- **Visible tests.** The candidate's own `test/test.mjs`, run in the same clone before the hidden files are added.
- **Attempts.** From the run.

## Leak controls

- The agent's repository is a new temporary git repository outside the AutomateCLI checkout. It holds the sequence's initial files and the accepted results of earlier tasks, and nothing else. Hidden checks, naive solutions and the accepted result of the current task are not in it.
- The app's store (including the memory database) is in a sibling directory. Arm 1 and arm 3 use a fresh store for each task; arm 2 uses one store for the sequence.
- Hidden checks stay in `evaluation/memory/sequences/<id>/tasks/<task>/hidden/`. Only the scorer reads them, after the agent has finished, and copies them into a fresh clone of the candidate commit alone.
- Before the hidden files are copied in, the scorer searches the candidate tree, the agent's worktree, the store, the run's logs and the recalled text for any file named like a hidden check, any hidden-check line of 40 or more characters that was not already in the agent's files, and any sentence of a later task's text. A hit makes the run invalid with the stage `leak`.
- The harness checks, for every run, that the recalled memory came only from the runs it may come from: nothing in arm 1; only the sequence's own earlier runs in arm 2; only the donor's runs in arm 3. A violation makes the run invalid with the stage `memory-isolation`.
- This does not stop an agent that can run shell commands from searching the whole disk. It is a limit of this design. Account CLIs (coding agents on a personal subscription with full shell access) are refused unless `--allow-account-cli` is passed, and a registered run that uses one says so next to its results.

## Metrics

Primary: **convention adherence on later tasks**, the share of valid later-task runs whose hidden convention check passes. A run with no patch, or a patch that does not implement the feature, fails the check. Hidden.

Secondary:

- **Task success**: the share of valid runs (all tasks, and later tasks separately) whose hidden functional check passes.
- **Attempts**: mean attempts per run.
- **Conditional adherence**: adherence among later-task runs whose functional check passed.
- **Memory present**: the share of valid later-task arm 2 runs whose recalled memory contains a convention keyword.
- **Recalled size**: characters and approximate tokens of recalled memory, by arm and task position, and the arm 3 to arm 2 ratio for matched runs.
- Invalid runs by arm and stage.

## Repeats and order

Every usable sequence runs under every arm for the number of repeats registered above. A repeat is a complete pass. Within a repeat:

1. Arm 2 runs on every sequence, in id order. These runs also produce the donor memory for arm 3.
2. Then, for each sequence in id order, arm 1 and arm 3 run, and which of the two goes first alternates with the sequence's position and the repeat.

Within one sequence run the tasks are always in their fixed order. Each task starts after the previous one has been scored and its accepted result committed. Runs go one at a time.

## Analysis

The unit of comparison is the **cell**: one later task of one sequence (15 cells). All comparisons are paired by cell, and within a cell by repeat.

For arm 2 against arm 1, and arm 2 against arm 3, separately:

1. For each cell, the adherence rate of each arm over its valid runs, and the difference arm 2 minus the other arm. Cells where either arm has no valid run are not analysed.
2. The mean difference over cells, the number of cells where arm 2 is better, worse and tied, and an **exact two-sided sign test** over the cells that are not tied. This is the primary test. It treats a cell as one observation, because the repeats of one task share its code.
3. As a secondary check, the **exact McNemar test** over run-level pairs (same sequence, task and repeat, both runs valid): the discordant pairs are counted, and the p-value is the exact two-sided binomial probability of a split at least as uneven with probability 1/2. It is reported, but the sign test over cells decides, because run-level pairs within a cell are not independent.
4. A per-protocol view of the same comparison, restricted to arm 2 runs whose recalled memory contained a convention keyword, so that a failure of recall can be told apart from a failure of memory to help. Reported, never used for the decision.

Task success and attempts are reported as arm-by-arm tables with the same paired differences and tests, without a decision attached.

Sensitivity: adherence with every invalid run counted as a failure.

## Invalid runs

A run is invalid if anything other than the agent's own result stopped it: the model or engine could not be reached, the repair engine exited with an error, setup, a check or the review could not complete, scoring failed, a leak was found, recalled memory came from a source it may not, or an earlier run it depends on was invalid. An agent that finishes and produces a patch that fails the visible tests, or produces no patch, or whose patch fails the review, is a valid run and counts as a failure of whatever it did not do. In particular, a valid run whose outcome the app did not save (because the checks or the review did not pass) simply gives later runs less memory; that is a result, not an error.

Invalid runs are written to `runs.jsonl` with their stage and reason. They are never retried, replaced or removed. If the share of invalid runs differs between any two arms by more than the invalid share gap above, the results say so next to the headline number, and the decision cannot be "returns to the pitch".

## Stopping

All planned runs are executed, with one exception. If 5 invalid runs happen in a row, the harness stops and writes the summary with the reason. A stopped series is incomplete and cannot produce the decision "returns to the pitch". A fix to the setup starts a new series.

## Records

Every task run is one JSON line in `evaluation/memory/runs/<timestamp>/runs.jsonl`: the model, the settings hash, the AutomateCLI commit and whether the tree was modified, the protocol hash and whether it was committed, the sequence, arm, repeat and task, the exact recalled memory text with its size and sources, the isolation check, the functional and convention results, attempts, timings, and the reason for any invalid run. The app's logs, the candidate patch and the full delivered context for each run are in `artifacts/`. `plan.json` lists every planned run, so a run that never happened is visible. The donor memory snapshots are kept in `donors/`. `summary.json` and `summary.md` are computed from `runs.jsonl` and nothing else, including the decision.

Run directories are ignored by git. A registered result is copied to `evaluation/memory/results/<name>/` and committed together with its protocol hash.

## Decision point

The summary computes one of two outcomes.

**Memory returns to the pitch, with its number,** only if all of these hold:

1. The series is registered (not a pilot), complete (no early stop) and has at least the minimum number of analysable cells for both comparisons.
2. Arm 2's mean adherence over cells exceeds arm 1's by at least the decision margin, and exceeds arm 3's by at least the decision margin.
3. For each of the two comparisons, the exact two-sided sign test over cells gives p below the decision alpha, with the difference in arm 2's favour. Both must hold; no multiplicity correction is needed because both are required.
4. Arm 1's adherence is below the headroom ceiling, so there was room to improve.
5. Arm 2's memory-present share is at least the memory-present floor, and the median arm 3 to arm 2 size ratio over matched runs is between the size ratio floor and ceiling, so the comparison with arm 3 is about content and not about amount.
6. The invalid share differs between arms by no more than the invalid share gap.

The number that goes back into the pitch is then arm 2's adherence next to arm 1's and arm 3's, with the cell counts, the sign-test p-values, the model, the reviewer and the sequence set, and the statement that it was measured on six small synthetic repositories.

**Otherwise memory stays experimental.** The summary lists which conditions failed, and says which of these it is: no effect found with this model and these sequences (not "no effect"), a negative result (arm 2 below arm 1 or arm 3 with p below the alpha), no headroom, memory not recalled, or an incomplete series. A pilot never produces either outcome; its summary says so.

Whatever the outcome:

- The local SQLite journal stays. It is a cheap audit trail of what each run did, independent of whether recall improves results.
- Graphiti/Neo4j becomes an optional add-on, off by default, and is not part of any claim about memory until it is tested the same way.

## Limits

- Six small synthetic repositories with one convention each, 15 later tasks. They say nothing about large repositories or about conventions that are hard to state.
- One model and one reviewer. Results do not carry over to other models.
- The first task's text states the convention in plain words, and the app saves the task text. A convention that is never stated in a task would not reach memory at all in this design.
- The starting state of each task contains the earlier accepted code, so a model can also learn a convention by reading the repository. The test measures what memory adds beyond that; older code near the new work deliberately still uses the old style.
- The hidden checks are the only truth. A patch can follow the convention in a way the check does not recognise, and the reverse.
- Runs within a cell share their code, so run-level intervals are too narrow; the cell-level comparison is the one to rely on.
- A pilot run is a check that the harness works. It is labelled pilot in every record and is never reported as a result.
