# patchrecall/server/process.ts

## Purpose
Provides hardened cross-platform child process execution (`execute`), binary resolution (`findExecutable`), secret redaction (`redact`), error wrapping (`CommandExecutionError`), and a dedicated sandboxed Git subprocess wrapper (`git`).

## Exports / Public API
- `function findExecutable(name: string): string | null`:
  - Resolves executable binaries in PATH with Windows-specific extension checks (`.cmd`, `.bat`, `.exe`, `.com`).
- `class CommandExecutionError extends Error`:
  - Error class containing `result: { code: number | null; output: string; stdout: string }`.
- `function redact(text: string): string`:
  - Removes ANSI escape codes, scrubs environment secret values (>= 6 chars for any env matching `KEY|TOKEN|SECRET|PASSWORD`), and masks OpenAI (`sk-...`) and Google (`AIza...`) keys with `[redacted]`.
- `async function execute(spec: Command, options?: { cwd?: string; input?: string; signal?: AbortSignal; timeoutMs?: number; onOutput?: (text: string) => void; env?: Record<string, string>; inheritEnv?: boolean }): Promise<{ code: number; output: string; stdout: string }>`:
  - Primary execution engine with tree termination, timeout management, output bounds, and stream decoding.
- `async function git(cwd: string, args: string[], signal?: AbortSignal): Promise<string>`:
  - Invokes Git in `cwd` with 30s timeout, non-interactive environment, and `inheritEnv: false`.

## Key Logic
1. **Windows vs POSIX Binary Spawning**:
   - On Windows: maps `.cmd` / `.bat` scripts to `%COMSPEC% /d /s /c <script> ...args`. Rejects `.ps1` explicitly.
   - On POSIX: spawns detached process group (`detached: true`) for clean group signalling.
2. **Process Tree Termination**:
   - On Windows: executes `taskkill /pid <pid> /T /F` to eliminate children and grandchildren.
   - On POSIX: sends `SIGTERM` to `-child.pid`, with 2-second escalation timer to `SIGKILL`.
   - Has a 5-second hard deadline timer if process does not exit, rejecting with captured partial output.
3. **Safety Caps & Streaming**:
   - Maximum output cap: 2 MB (`2_000_000` chars). Exceeding this stops execution and rejects with partial captured output.
   - UTF-8 chunk decoding using `StringDecoder("utf8")`.
   - Line-by-line callback `onOutput` wrapped in `safeOutput` so subscriber crashes do not abort child process execution.
4. **Secret Scrubbing**:
   - All captured output and streamed lines pass through `redact()` before being exposed or persisted.

## Inputs, Outputs, Side Effects
- Inputs: `Command`, paths, stdin strings, `AbortSignal`, timeout ms, env dictionaries.
- Outputs: `{ code: number; output: string; stdout: string }` or throws `CommandExecutionError`.
- Side effects: Spawns OS processes, creates/destroys process groups, writes stdin, reads stdout/stderr.

## Dependencies on Other Project Files
- Imports: `gitEnvironment` from `./env`, `Command` from `./types`.
- Depended on by: `patchrecall/server/projects.ts`, `patchrecall/server/project-execution.ts`, `patchrecall/server/workflow.ts`, `patchrecall/server/memory-journal.ts`, `patchrecall/server/engines/aider.ts`, `patchrecall/server/engines/greptile.ts`, `patchrecall/server/engines/graphiti.ts`.

## Invariants / Assumptions
- Output must be redacted before being returned to callers or saved to store.
- Windows batch scripts must run through `%COMSPEC%` with `/d /s /c`.
- Git operations must never prompt for interactive credentials (`inheritEnv: false` + `gitEnvironment()`).

## Smells, Bugs, Dead Code, Security Concerns
- `taskkill` spawning on Windows could fail if permissions are restricted; falls back to `child.kill()`.
- Windows process tree termination via `taskkill` is asynchronous and spawns another child process.

## Tests Covering It
- `patchrecall/tests/boundaries.test.ts` (explicitly tests timeout kill, process cancellation, credential redaction, and output size caps).
- `patchrecall/tests/repositories.test.ts`
- `patchrecall/tests/workflow.test.ts`
