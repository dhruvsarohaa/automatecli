# patchrecall/server/project-execution.ts

## Purpose
Executes repository setup and verification commands either directly on the host in an isolated environment or inside a hardened, resource-constrained Docker container.

## Exports / Public API
- `export { projectEnvironment }`: Re-exported from `./env`.
- `async function executeProject(command: Command, project: Project, worktree: string, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<{ code: number; output: string; stdout: string }>`:
  - Dispatches execution to host or container, expanding `{worktree}` tokens.

## Key Logic
1. **Worktree Placeholder Expansion**:
   - Replaces `{worktree}` in `command.command` and `command.args` with `/workspace` (container) or forward-slash normalized worktree path (host).
2. **Host Execution Mode**:
   - Spawns command in `worktree` with `inheritEnv: false`.
   - Passes strictly sanitized `projectEnvironment()` plus `CI: "true"` and `GIT_TERMINAL_PROMPT: "0"`.
3. **Hardened Container Execution Mode**:
   - Validates `project.runtime.image` against strict image name regex.
   - Generates randomized container name `automatecli-check-<uuid>`.
   - Sets up automatic abort cleanup via `docker rm -f <name>` if aborted.
   - Applies defense-in-depth container isolation flags:
     - `--rm`
     - `--init` (reaps zombie processes)
     - `--cap-drop=ALL` (strips all root/kernel capabilities)
     - `--security-opt=no-new-privileges` (prevents suid escalation)
     - `--pids-limit=256` (fork bomb mitigation)
     - `--memory=2g` (cramped memory ceiling)
     - `--cpus=2` (CPU quota)
     - Bind mount: `source=${worktree},target=/workspace`

## Inputs, Outputs, Side Effects
- Inputs: `Command`, `Project`, `worktree` path, abort signal, timeout.
- Outputs: `{ code: number; output: string; stdout: string }`.
- Side effects: Spawns host processes or runs/kills Docker containers; writes/executes code within the worktree.

## Dependencies on Other Project Files
- Imports: `execute` from `./process`, `projectEnvironment` from `./env`, `Command`, `Project` from `./types`.
- Depended on by: `patchrecall/server/projects.ts`, `patchrecall/server/workflow.ts`, `patchrecall/server/readiness.ts`.

## Invariants / Assumptions
- Project execution must NEVER inherit cloud credentials or auth tokens.
- `{worktree}` must always be expanded prior to passing to the executor.

## Smells, Bugs, Dead Code, Security Concerns
- Bind mount in container mode allows container to write back to the host worktree files (intended for build/test outputs, but untrusted scripts can modify files in the worktree; changes are audited by Git in the workflow).

## Tests Covering It
- `patchrecall/tests/repositories.test.ts`
- `patchrecall/tests/workflow.test.ts`
- `patchrecall/tests/boundaries.test.ts`
