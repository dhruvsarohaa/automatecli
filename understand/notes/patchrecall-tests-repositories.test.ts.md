# patchrecall/tests/repositories.test.ts

## Purpose
Integration and unit test suite verifying repository URL parsing, concurrent GitHub cloning serialization, staging directory cleanup, clone cancellation, toolchain detection, and credential isolation during command execution.

## Exports / Public API
- Test suite running under `node:test`.

## Key Logic
1. **GitHub URL Validation**:
   - Accepts canonical URLs and SSH format.
   - Asserts rejection of SSRF vectors: `file://`, plain HTTP, evil domains (`github.com.evil.test`), user credentials (`key@`), query parameters, CLI option injection (`--upload-pack`).
2. **Concurrent Cloning Serialization (`RepositoryConnector`)**:
   - Asserts duplicate simultaneous clone requests share a single underlying Git clone operation.
3. **Safe Cleanup on Failure & Cancellation**:
   - Verifies that failed or cancelled clones remove their temporary staging directory without leaving orphaned files.
   - Verifies that abort signal cleanly kills background clone child processes.
4. **Toolchain Detection**:
   - Verifies automatic selection of `packageManager` (e.g. `pnpm@10.0.0` with `--frozen-lockfile`).
   - Verifies detection of TypeScript vs JavaScript.
   - Verifies Vitest runs in non-watch batch mode (`--run`).
   - Verifies exclusion of `echo "Error: no test specified"` and dev servers (`vite dev`).
5. **Credential Sandboxing**:
   - Sets a test secret in `process.env`.
   - Executes command via `executeProject`; verifies child process has `process.env.PATH` but `process.env.AUTOMATECLI_TEST_SECRET === undefined`.

## Inputs, Outputs, Side Effects
- Inputs: Temporary git repos, package.json files.
- Outputs: Test assertions.
- Side effects: Creates and cleans up temporary directories in OS temp directory.

## Dependencies on Other Project Files
- Imports: `githubUrl`, `RepositoryConnector`, `detectToolchain` from `../server/projects`, `execute`, `git` from `../server/process`, `executeProject` from `../server/project-execution`.

## Invariants / Assumptions
- Project execution commands must never inherit ambient secrets from the server process.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- Self-executing via `npm test`.
