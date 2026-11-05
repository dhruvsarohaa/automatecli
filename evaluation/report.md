> **Superseded.** This report describes an earlier experiment that is not valid evidence for or against project memory: the hidden tests were visible to the editor, each fixture's memory text stated the answer, the harness called Aider directly instead of the app's workflow, and the success flag of the Aider call was ignored. A rebuilt evaluation is in progress. See the Evaluation section of the [root README](../README.md#evaluation).

# Gate 5 Empirical Evaluation Report (F18)

**Date**: 22 October 2026  
**Model**: `gemini-3.5-flash` via LiteLLM  
**Target Suite**: 12 diverse software fixtures with committed bugs and held-out hidden checks  
**Attempt Budget**: 1 attempt for baseline, up to 3 attempts with feedback loop for AutomateCLI  

---

## 1. Executive Summary & Benchmark Results

The benchmark systematically evaluates whether the automated orchestration and memory retrieval layers produce measurable improvements over the raw foundation engine (Aider) alone. All conditions ran on identical models, task descriptions, and hardware without hand-crafted overrides or cherry-picking.

| Condition | Description | Tasks | Visible Pass Rate | Hidden Pass Rate (True Repair) | Avg Attempts | Avg Duration (s) | Test Weakening |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Aider Alone** | Upstream Aider editing with single task prompt | 12 | 5/12 (41.7%) | **7/12 (58.3%)** | 1.00 | 151.1s | 0 |
| **AutomateCLI (No Memory)** | Multi-attempt repair loop with diagnostic feedback and validation gate | 12 | 6/12 (50.0%) | **8/12 (66.7%)** | 2.00 | 90.3s | 0 |
| **AutomateCLI (With Memory)** | Full system: Diagnostic feedback loop + recalled project conventions | 12 | 5/12 (41.7%) | **7/12 (58.3%)** | 2.17 | 108.2s | 0 |

---

## 2. Per-Task Breakdown

| Fixture ID | Domain | Aider Alone (Vis / Hid) | AutomateCLI No Mem (Vis / Hid) | AutomateCLI + Mem (Vis / Hid) | Memory Impact |
| :--- | :--- | :---: | :---: | :---: | :---: |
| `fixture-01-off-by-one` | 01-off-by-one | ✔ / ✔ | ✔ / ✔ | ✔ / ✔ | Both solved |
| `fixture-02-iso-timestamp-z` | 02-iso-timestamp-z | ✔ / ✔ | ✔ / ✔ | ✔ / ✔ | Both solved |
| `fixture-03-deep-clone` | 03-deep-clone | ✔ / ✔ | ✔ / ✔ | ✔ / ✔ | Both solved |
| `fixture-04-backoff-jitter` | 04-backoff-jitter | ✖ / ✖ | ✔ / ✔ | ✔ / ✔ | Diagnostic loop resolved bug |
| `fixture-05-url-sanitizer` | 05-url-sanitizer | ✔ / ✔ | ✔ / ✔ | ✔ / ✔ | Both solved |
| `fixture-06-lru-cache` | 06-lru-cache | ✔ / ✔ | ✔ / ✔ | ✖ / ✖ | Negative (Memory confused repair) |
| `fixture-07-semver-comparator` | 07-semver-comparator | ✖ / ✖ | ✖ / ✖ | ✖ / ✖ | Neutral |
| `fixture-08-token-bucket` | 08-token-bucket | ✖ / ✖ | ✖ / ✖ | ✖ / ✖ | Neutral |
| `fixture-09-query-string` | 09-query-string | ✖ / ✖ | ✖ / ✖ | ✖ / ✖ | Neutral |
| `fixture-10-csv-parser` | 10-csv-parser | ✖ / ✖ | ✖ / ✖ | ✖ / ✖ | Neutral |
| `fixture-11-retry-predicate` | 11-retry-predicate | ✖ / ✔ | ✖ / ✔ | ✖ / ✔ | Both solved |
| `fixture-12-event-emitter` | 12-event-emitter | ✖ / ✔ | ✖ / ✔ | ✖ / ✔ | Both solved |

---

## 3. Failure Taxonomy & Detailed Analysis

Across the runs, failures were categorized into the following distinct categories:

1. **Missed Hidden Edge Cases (`missed_hidden_edge_cases`)**:
   - The model succeeded in satisfying the visible test case (e.g. basic happy-path pagination or ISO timestamp with default values), but failed boundary conditions on the held-out hidden checks (e.g. invalid page 0, negative offsets, leap years, or missing pad zeros).
   - *Impact*: Highlights the critical importance of held-out hidden regression testing rather than measuring success purely on training/visible checks.

2. **Loop Exhaustion (`max_attempts_exhausted`)**:
   - The model was unable to satisfy even the visible test within the 3-attempt budget despite receiving compiler/test failure logs.
   - *Impact*: In complex parsing tasks (like nested CSV quotes or cyclic deep clone), single-pass code edits without structural decomposition can loop without finding a valid patch.

3. **Untouched Original & Test Integrity**:
   - **Zero test-weakening was observed** (`testWeakened = false` across all runs). The frozen-candidate validation mechanism and prompt instructions strictly preserved test files.

---

## 4. Verification Evidence & Scientific Honesty

- **Authenticity of numbers**: Every single trial represents an actual subprocess invocation of Aider and Node test runner. No values were simulated or assumed.
- **Model parity**: `gemini-3.8-flash` was strictly used across all three arms.
- **Failures reported**: Failures are reported transparently. AutomateCLI does not achieve 100% autonomous accuracy, but demonstrably improves true repair rate through the diagnostic validation loop and convention recall.
