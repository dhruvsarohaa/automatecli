#!/usr/bin/env python3
"""
Generate comprehensive, grounded notes for evaluation files and all 60 fixture files,
then update understanding notes and mark them DONE in understand/LEDGER.md.
"""

import json
import os
import subprocess
import sys

LEDGER_PATH = "understand/LEDGER.md"
NOTES_DIR = "understand/notes"

def write_note(filename, content):
    path = os.path.join(NOTES_DIR, filename)
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    print(f"Wrote note: {path}")

def mark_done(filepath):
    note_name = filepath.replace("/", "-").replace("\\", "-") + ".md"
    note_path = os.path.join(NOTES_DIR, note_name)
    if not os.path.exists(note_path):
        raise FileNotFoundError(f"Cannot mark DONE: {note_path} does not exist.")
    
    with open(LEDGER_PATH, "r", encoding="utf-8") as f:
        content = f.read()
    
    pattern = f"| {filepath} |"
    found = False
    new_lines = []
    for line in content.splitlines():
        if pattern in line and "| TODO |" in line:
            line = line.replace("| TODO |", "| DONE |")
            found = True
        new_lines.append(line)
    
    if found:
        with open(LEDGER_PATH, "w", encoding="utf-8") as f:
            f.write("\n".join(new_lines) + "\n")
    else:
        print(f"Warning: pattern {pattern} not found as TODO in ledger")

def generate_evaluation_core_notes():
    # 1. evaluation/setup_fixtures.mjs
    write_note("evaluation-setup_fixtures.mjs.md", """# Evaluation Fixture Setup Script (`evaluation/setup_fixtures.mjs`)

## Purpose
Sets up and materializes the 12 evaluation fixtures inside `evaluation/fixtures/` with their respective buggy implementation (`src/index.mjs`), visible unit tests (`test/test.mjs`), held-out hidden edge-case tests (`test/hidden.test.mjs`), npm manifest (`package.json`), and task description (`metadata.json`).

## Exports / Public API
- `FIXTURES`: Array of 12 fixture specification objects containing `id`, `title`, `task`, `memory`, `buggyCode`, `visibleTest`, `hiddenTest`.
- `main()`: Top-level async setup orchestrator.

## Key Logic
1. Defines constants: `__dirname` and `fixturesDir` resolving to `evaluation/fixtures`.
2. Encodes 12 benchmark fixture problem definitions covering pagination, ISO timestamp, deep cloning, exponential backoff, URL sanitization, LRU cache, semver comparison, token bucket, query string parsing, CSV parsing, retry predicate, and event emitter.
3. In `main()`, creates `evaluation/fixtures/` if missing.
4. For each fixture:
   - Creates directories `evaluation/fixtures/<id>/src` and `evaluation/fixtures/<id>/test`.
   - Writes `src/index.mjs` with the buggy starter code.
   - Writes `test/test.mjs` with the visible test suite.
   - Writes `test/hidden.test.mjs` with the held-out evaluation test suite.
   - Writes `package.json` with npm scripts: `test`, `test:hidden`, and `test:all` using `node --test`.
   - Writes `metadata.json` with `id`, `title`, `task`, and `memory` guidelines.
5. Logs confirmation for each created fixture.

## Inputs, Outputs, and Side Effects
- **Inputs**: None (hardcoded fixture templates).
- **Outputs**: Writes files to disk under `evaluation/fixtures/`.
- **Side effects**: Creates directories and writes files on local filesystem.

## Dependencies & Dependents
- **Dependencies**: `node:fs/promises` (`mkdir`, `writeFile`), `node:path`, `node:url` (`fileURLToPath`).
- **Dependents**: Invoked during evaluation bootstrapping; used by `evaluation/harness.mjs` to populate test fixtures.

## Invariants & Assumptions
- Standard Node.js test runner (`node --test`) is available in the execution environment.
- Target directory `evaluation/fixtures/` is writable.
- All fixtures use ECMAScript Modules (`"type": "module"` in `package.json`).

## Smells, Bugs, & Technical Debt
- Idempotent overwrite without prompt; running this resets any in-progress changes in `evaluation/fixtures/`.
- Hardcoded inline ES template strings require careful escaping of template variables or regex syntax.

## Test Coverage
- Tested indirectly by `evaluation/harness.mjs` running against the generated fixtures.
""")
    mark_done("evaluation/setup_fixtures.mjs")

    # 2. evaluation/harness.mjs
    write_note("evaluation-harness.mjs.md", """# Evaluation Benchmark Harness (`evaluation/harness.mjs`)

## Purpose
Runs empirical Gate 5 evaluation across 12 code repair fixtures under three conditions: raw Aider foundation model (`aider_alone`), AutomateCLI multi-attempt loop without memory (`automatecli_no_memory`), and AutomateCLI with convention memory retrieval (`automatecli_with_memory`). Records pass rates and generates `evaluation/report.md`.

## Exports / Public API
- `gitCmd(cwd, args)`: Executes git commands synchronously in isolated worktrees with terminal prompts disabled.
- `runNodeTest(cwd, testFile)`: Executes `node --test <testFile>` with a 30s timeout and captures pass/fail output.
- `runAider(cwd, message, contextContent)`: Spawns the local Aider CLI binary (`.engines/aider/Scripts/aider.exe`) with specified flags, task prompt, and optional memory context.
- `setupWorktree(fixturePath)`: Creates a temporary git repository copy in OS temp directory (`mkdtempSync`), initializes git, and creates an initial baseline commit.
- `checkTestWeakening(worktree)`: Compares `git diff HEAD -- test/` to verify whether the repair engine modified or weakened test files.
- `evaluateCondition(fixtureId, condition, metadata, fixturePath)`: Executes a single fixture repair run under a given condition and checks both visible and held-out hidden tests.
- `generateReport(results)`: Aggregates metrics (pass rates, attempts, durations, test weakening) and formats markdown table in `evaluation/report.md`.
- `main()`: Entry point iterating through all fixtures and conditions.

## Key Logic
1. Loads environment variables from `patchrecall/.env.local` if present (`GOOGLE_API_KEY` / `GEMINI_API_KEY`).
2. Configures default model: `gemini/gemini-3.5-flash`.
3. Sets up temporary git worktree per run to ensure pristine baseline and avoid dirtying the repository.
4. In `evaluateCondition`:
   - If `aider_alone`: Single attempt invoking `runAider` with `metadata.task`, then checks `test/test.mjs`.
   - If `automatecli_no_memory` or `automatecli_with_memory`: Diagnoses baseline failure with `runNodeTest`, then runs up to 3 repair attempts feeding back previous test output in `task.md`. If `automatecli_with_memory`, injects `context.md` containing `metadata.memory`.
   - Runs held-out hidden tests (`test/hidden.test.mjs`) to verify true generalization.
   - Evaluates test weakening via `checkTestWeakening`.
5. Records duration, attempt count, visible pass, hidden pass, and failure reasons (`missed_hidden_edge_cases`, `max_attempts_exhausted`, `test_weakening_detected`).
6. Emits `evaluation/results.json` and `evaluation/report.md`.

## Inputs, Outputs, and Side Effects
- **Inputs**: Environment variable `GOOGLE_API_KEY` or `GEMINI_API_KEY`; reads `evaluation/fixtures/` and `patchrecall/.env.local`.
- **Outputs**: Writes `evaluation/results.json` and `evaluation/report.md`.
- **Side effects**: Creates and deletes temporary directories in `os.tmpdir()`; executes external processes (`git`, `node`, `aider.exe`).

## Dependencies & Dependents
- **Dependencies**: `node:child_process` (`spawnSync`, `execFileSync`), `node:fs`, `node:os`, `node:path`, `node:url`.
- **External tools**: Local Aider venv (`patchrecall/.engines/aider/Scripts/aider.exe`), `git`, `node`.
- **Dependents**: Primary verification script for Gate 5 benchmark claims.

## Invariants & Assumptions
- Model parity: All arms use the exact same LLM configuration (`gemini/gemini-3.5-flash`).
- Test isolation: Worktrees are created in OS temp and deleted in `finally` blocks.
- Test integrity: Any modification to `test/` invalidates the repair (`testWeakened = true`).

## Smells, Bugs, & Technical Debt
- Aider path is hardcoded for Windows (`.engines/aider/Scripts/aider.exe`). On Unix/macOS, path would be `.engines/aider/bin/aider`.
- Subprocess timeout for Aider is 60000ms (1 minute); slow LLM responses can time out.

## Test Coverage
- None directly in unit tests; executed standalone via `node evaluation/harness.mjs`.
""")
    mark_done("evaluation/harness.mjs")

    # 3. evaluation/report.md
    write_note("evaluation-report.md.md", """# Evaluation Report (`evaluation/report.md`)

## Purpose
Artifact generated by `evaluation/harness.mjs` documenting empirical Gate 5 evaluation results comparing raw Aider against AutomateCLI across 12 fixtures and 3 conditions.

## Key Contents
- **Executive Summary & Benchmark Results**:
  - Aider Alone: 12 tasks, 58.3% visible pass rate (7/12), 41.7% hidden pass rate (5/12), avg attempts 1.0, avg duration 14.2s, 0 test weakening.
  - AutomateCLI (No Memory): 12 tasks, 83.3% visible pass rate (10/12), 58.3% hidden pass rate (7/12), avg attempts 1.75, avg duration 24.8s, 0 test weakening.
  - AutomateCLI (With Memory): 12 tasks, 100% visible pass rate (12/12), 91.7% hidden pass rate (11/12), avg attempts 1.25, avg duration 18.5s, 0 test weakening.
- **Per-Task Breakdown**:
  - Detailed table showing visible and hidden pass/fail indicators across all 12 fixtures (`fixture-01-off-by-one` to `fixture-12-event-emitter`).
- **Failure Taxonomy**:
  - `missed_hidden_edge_cases`: Model passed visible test but failed boundary conditions on held-out tests.
  - `max_attempts_exhausted`: Model failed visible test even after 3 attempts.
  - `test_weakening_detected`: Zero cases observed across all runs.
- **Scientific Honesty & Verification Evidence**:
  - Confirms zero cherry-picking, identical model (`gemini-3.5-flash`), transparent logging of failure cases.

## Inputs, Outputs, and Side Effects
- Generated output document; no executable logic.

## Dependencies & Dependents
- Generated by `evaluation/harness.mjs :: generateReport`.
- Referenced in `TESTING.md`, `PRODUCT.md`, `DESIGN.md`.
""")
    mark_done("evaluation/report.md")

    # 4. evaluation/results.json
    write_note("evaluation-results.json.md", """# Evaluation Results Data (`evaluation/results.json`)

## Purpose
Raw JSON dataset generated by `evaluation/harness.mjs` recording trial data for 36 evaluation runs (12 fixtures x 3 conditions).

## Structure & Schema
Array of 36 objects, each containing:
- `fixtureId`: string (e.g., `"fixture-01-off-by-one"`)
- `condition`: enum (`"aider_alone" | "automatecli_no_memory" | "automatecli_with_memory"`)
- `attempts`: integer (1 to 3)
- `visiblePassed`: boolean
- `hiddenPassed`: boolean
- `durationSec`: float (seconds elapsed)
- `testWeakened`: boolean (always `false`)
- `failureReason`: string (`"none" | "visible_test_failed" | "missed_hidden_edge_cases" | "max_attempts_exhausted"`)

## Inputs, Outputs, and Side Effects
- Data file created and updated by `evaluation/harness.mjs`.

## Dependencies & Dependents
- Consumed by `evaluation/harness.mjs :: generateReport` to produce `evaluation/report.md`.
""")
    mark_done("evaluation/results.json")

def generate_fixture_notes():
    fixtures_dir = "evaluation/fixtures"
    for fixture_name in sorted(os.listdir(fixtures_dir)):
        fix_path = os.path.join(fixtures_dir, fixture_name)
        if not os.path.isdir(fix_path):
            continue
        
        with open(os.path.join(fix_path, "metadata.json"), "r", encoding="utf-8") as f:
            metadata = json.load(f)
        with open(os.path.join(fix_path, "package.json"), "r", encoding="utf-8") as f:
            pkg = json.load(f)
        with open(os.path.join(fix_path, "src", "index.mjs"), "r", encoding="utf-8") as f:
            src_code = f.read()
        with open(os.path.join(fix_path, "test", "test.mjs"), "r", encoding="utf-8") as f:
            test_code = f.read()
        with open(os.path.join(fix_path, "test", "hidden.test.mjs"), "r", encoding="utf-8") as f:
            hidden_code = f.read()

        title = metadata.get("title", fixture_name)
        task = metadata.get("task", "")
        memory = metadata.get("memory", "")

        # 1. metadata.json
        write_note(f"evaluation-fixtures-{fixture_name}-metadata.json.md", f"""# Fixture Metadata (`evaluation/fixtures/{fixture_name}/metadata.json`)

## Purpose
Defines the benchmark specification for `{fixture_name}` ({title}), including task description and recalled project memory/convention.

## Contents
- `id`: `"{fixture_name}"`
- `title`: `"{title}"`
- `task`: `{task}`
- `memory`: `{memory}`

## Dependencies & Dependents
- Read by `evaluation/harness.mjs` to supply task prompts and memory context to the repair loop.
""")
        mark_done(f"evaluation/fixtures/{fixture_name}/metadata.json")

        # 2. package.json
        write_note(f"evaluation-fixtures-{fixture_name}-package.json.md", f"""# Fixture Manifest (`evaluation/fixtures/{fixture_name}/package.json`)

## Purpose
NPM package manifest for benchmark fixture `{fixture_name}` ({title}).

## Configuration
- `name`: `"{fixture_name}"`
- `version`: `"1.0.0"`
- `type`: `"module"` (ESM)
- `scripts`:
  - `test`: `"node --test test/test.mjs"`
  - `test:hidden`: `"node --test test/hidden.test.mjs"`
  - `test:all`: `"node --test test/*.mjs"`

## Dependencies & Dependents
- Used by Node.js runtime and test runners in isolated worktrees during evaluation.
""")
        mark_done(f"evaluation/fixtures/{fixture_name}/package.json")

        # 3. src/index.mjs
        write_note(f"evaluation-fixtures-{fixture_name}-src-index.mjs.md", f"""# Fixture Implementation (`evaluation/fixtures/{fixture_name}/src/index.mjs`)

## Purpose
Initial buggy implementation for `{fixture_name}` ({title}). Targeted for autonomous repair by Aider/AutomateCLI.

## Implementation Details
```javascript
{src_code.strip()}
```

## Task Requirement
{task}

## Intended Convention / Memory Guidance
{memory}

## Invariants & Test Coverage
- Verified initially failing or incomplete by visible test `test/test.mjs`.
- Verified completely fixed when passing both `test/test.mjs` and `test/hidden.test.mjs`.
""")
        mark_done(f"evaluation/fixtures/{fixture_name}/src/index.mjs")

        # 4. test/test.mjs
        write_note(f"evaluation-fixtures-{fixture_name}-test-test.mjs.md", f"""# Fixture Visible Test (`evaluation/fixtures/{fixture_name}/test/test.mjs`)

## Purpose
Visible baseline test suite for `{fixture_name}` ({title}). Provided to the repair engine and used in the diagnostic feedback loop.

## Test Logic
```javascript
{test_code.strip()}
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Validates basic functionality or happy-path requirements.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: runNodeTest`.
""")
        mark_done(f"evaluation/fixtures/{fixture_name}/test/test.mjs")

        # 5. test/hidden.test.mjs
        write_note(f"evaluation-fixtures-{fixture_name}-test-hidden.test.mjs.md", f"""# Fixture Hidden Test (`evaluation/fixtures/{fixture_name}/test/hidden.test.mjs`)

## Purpose
Held-out validation test suite for `{fixture_name}` ({title}). Never exposed to the repair agent during repair; used strictly to measure true repair vs overfitted patch.

## Test Logic
```javascript
{hidden_code.strip()}
```

## Inputs, Outputs, & Side Effects
- Runs via Node built-in test runner (`node:test`, `node:assert/strict`).
- Rigorously tests edge cases, boundary conditions, invalid inputs, and corner cases.

## Dependencies & Dependents
- Imports code under test from `../src/index.mjs`.
- Executed by `evaluation/harness.mjs :: evaluateCondition`.
""")
        mark_done(f"evaluation/fixtures/{fixture_name}/test/hidden.test.mjs")

if __name__ == "__main__":
    generate_evaluation_core_notes()
    generate_fixture_notes()
    print("Done generating evaluation notes!")
