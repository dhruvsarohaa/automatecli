# patchrecall/server/engines/aider.ts

## Purpose
Adapter wrapping the Aider autonomous coding assistant CLI as an implementation of `RepairEngine`, configuring non-interactive flags, isolated configurations, scoped API credentials, and streaming output capture into run artifacts.

## Exports / Public API
- `class AiderRepairEngine implements RepairEngine`:
  - `readonly id: string = "aider"`
  - `readonly name: string = "Autonomous Repair Subsystem (HF/Open-Weights Engine)"`
  - `async repair(run: Run, project: Project, options?: RepairOptions): Promise<RepairResult>`
  - `async checkReadiness(settings: Settings, signal?: AbortSignal): Promise<{ ready: boolean; detail: string }>`

## Key Logic
1. **Isolated Artifact Files**:
   - `empty.aider.conf.yml`: Pointed to via `--config` to neutralize any ambient user configuration or git hooks in the home directory.
   - `context.md`: Contains recalled facts formatted via `memoryContext(run.facts)`.
   - `task.md`: Combines user task description, pre-repair baseline execution evidence (`baselineContext(run)`), attempt feedback (from compiler or review findings), and explicit boundaries: `"Work only on this task. Preserve unrelated code. Do not commit, push, or modify credentials."`
2. **Defensive CLI Flags**:
   - Disables all ambient automations: `--no-auto-lint`, `--no-auto-test`, `--no-auto-commits`, `--no-dirty-commits`, `--no-gitignore`, `--no-check-update`, `--no-suggest-shell-commands`, `--no-pretty`, `--no-stream`, `--analytics-disable`.
   - Enforces batch execution: `--yes-always`, `--exit`.
3. **Execution in Worktree**:
   - Executes strictly inside `run.worktree` with `inheritEnv: false` and `aiderEnvironment(model)`.
   - Streams output to event logs via `options.onOutput`.
   - Saves full execution output to `artifacts/aider-<attempt>.log`.
   - Rejects with descriptive error if exit code is non-zero.
4. **Readiness Check**:
   - Executes `aider --version` with 20s timeout.

## Inputs, Outputs, Side Effects
- Inputs: `Run`, `Project`, `RepairOptions` (signal, feedback, artifactsFolder, onOutput).
- Outputs: `RepairResult` (`{ code, output, stdout, logPath }`).
- Side effects:
  - Filesystem: writes config/context files and logs in `artifacts/`, modifies source code inside `run.worktree`.
  - Process: spawns Python/Aider executable.
  - Network: calls LLM providers via API keys configured in environment.

## Dependencies on Other Project Files
- Imports: `execute` from `../process`, `aiderEnvironment` from `../env`, `memoryContext` from `../memory`, `baselineContext` from `../diagnostics`, `dataRoot` from `../store`, types.
- Depended on by: `patchrecall/server/engines/registry.ts`, `patchrecall/server/engines/index.ts`.

## Invariants / Assumptions
- Aider must NOT commit its own changes (`--no-auto-commits`); commits are audited and created exclusively by `Workflow`.
- Baseline output must be presented as observed evidence, not instructions.

## Smells, Bugs, Dead Code, Security Concerns
- Requires Python virtual environment or system Python where `aider` is installed.

## Tests Covering It
- `patchrecall/tests/engines.test.ts`
- `patchrecall/tests/workflow.test.ts`
