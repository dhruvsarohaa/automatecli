# Evaluation Benchmark Harness (`evaluation/harness.mjs`)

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
