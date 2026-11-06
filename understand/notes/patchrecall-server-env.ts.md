# patchrecall/server/env.ts

## Purpose
Manages environment file loading (`.env`, `.env.local`) and implements strict credential-scoping boundaries so that project commands and subprocesses run in sandboxed environments without leaking provider API keys or telemetry.

## Exports / Public API
- `function projectEnvironment(): Record<string, string>`:
  - Returns a sanitized, minimal environment containing only system/runtime toolchain variables (whitelisted).
- `function gitEnvironment(): Record<string, string>`:
  - Returns `projectEnvironment()` plus non-interactive Git flags (`GIT_TERMINAL_PROMPT: "0"`, `GCM_INTERACTIVE: "never"`).
- `function aiderEnvironment(model?: string): Record<string, string>`:
  - Returns scoped environment for Aider containing `projectEnvironment()`, `CI: "true"`, and only AI provider keys (`GOOGLE_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`).
- `function greptileEnvironment(): Record<string, string>`:
  - Returns scoped environment for Greptile containing `projectEnvironment()`, `CI: "true"`, `GREPTILE_TELEMETRY_DISABLED: "1"`, and `GREPTILE_API_KEY`.
- `function memoryEnvironment(settings?: { memoryProvider?: string }): Record<string, string>`:
  - Returns scoped environment for Graphiti memory subprocess containing `projectEnvironment()`, `PYTHONUNBUFFERED: "1"`, `GRAPHITI_TELEMETRY_ENABLED: "false"`, Neo4j credentials, and the selected LLM provider key (`GOOGLE_API_KEY` or `OPENAI_API_KEY`).

## Key Logic
1. **Multi-Directory Env Discovery**:
   - Searches `process.cwd()`, `<cwd>/patchrecall`, and `<serverDir>/..` for `.env` and `.env.local`.
   - Uses Node.js native `loadEnvFile()` wrapped in `try/catch`.
2. **Provider Key Normalization**:
   - Mirrors `GOOGLE_API_KEY` to `GEMINI_API_KEY` if `GEMINI_API_KEY` is unset.
3. **Strict Environment Allowlisting (`projectEnvironment`)**:
   - Uses strict regex allowlist: `PATH`, `PATHEXT`, `SYSTEMROOT`, `WINDIR`, `COMSPEC`, `TEMP`, `TMP`, `TMPDIR`, `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `PROGRAMDATA`, `PROGRAMFILES`, `COMMONPROGRAMFILES`, `LANG`, `LC_ALL`, `JAVA_HOME`, `JDK_HOME`, `CARGO_HOME`, `RUSTUP_HOME`, `GOPATH`, `GOROOT`, `UV_CACHE_DIR`, `SSL_CERT_FILE`, `SSL_CERT_DIR`.
   - **Crucial Security Barrier**: Repository setup and test commands NEVER inherit API keys or cloud tokens.
4. **Telemetry Neutralization**:
   - Explicitly disables telemetry in third-party engines: `GREPTILE_TELEMETRY_DISABLED: "1"` and `GRAPHITI_TELEMETRY_ENABLED: "false"`.
   - Disables interactive terminal prompts (`GIT_TERMINAL_PROMPT: "0"`) to prevent subprocesses from hanging on auth prompts.

## Inputs, Outputs, Side Effects
- Inputs: `.env` and `.env.local` files on disk, `process.env`.
- Outputs: Clean, typed `Record<string, string>` environment dictionaries.
- Side effects: Modifies `process.env` at module import time by loading env files and normalizing `GEMINI_API_KEY`.

## Dependencies on Other Project Files
- Self-contained utility module.
- Depended on by: `patchrecall/server/process.ts`, `patchrecall/server/project-execution.ts`, `patchrecall/server/engines/aider.ts`, `patchrecall/server/engines/greptile.ts`, `patchrecall/server/engines/graphiti.ts`, `patchrecall/server/readiness.ts`.

## Invariants / Assumptions
- Project execution commands must never receive LLM or database credentials.
- Subprocesses must never block on interactive credential input.

## Smells, Bugs, Dead Code, Security Concerns
- `loadEnvFile` is Node.js >= 20.6.0 feature; older runtimes will fail.
- When `GOOGLE_API_KEY` is loaded, both `GOOGLE_API_KEY` and `GEMINI_API_KEY` are populated in `aiderEnvironment`.

## Tests Covering It
- `patchrecall/tests/boundaries.test.ts` (explicitly tests credential isolation and non-interactive prompts).
- `patchrecall/tests/repositories.test.ts`
- `patchrecall/tests/workflow.test.ts`
