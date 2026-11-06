# patchrecall/server/projects.ts

## Purpose
Handles local repository inspection, canonical GitHub repository URL validation and managed cloning, automatic toolchain and language detection (Node/TS, Python, Java/Maven, Java/Gradle, Rust, Go, .NET, CMake), and project configuration updates from committed Git trees.

## Exports / Public API
- `export { findExecutable }`: Re-exported from `./process`.
- `function githubUrl(input: string): { url: string; owner: string; repository: string }`:
  - Validates and sanitizes GitHub URLs, rejecting credential injection, ports, query strings, and fragments.
- `class RepositoryConnector`:
  - `constructor(public directory: string, private run = execute)`
  - `async connect(input: { path?: string; url?: string }, signal?: AbortSignal): Promise<Project>`
- `async function detectToolchain(folder: string, files: string[], readText?: (file: string) => Promise<string>): Promise<Pick<Project, "language" | "setup" | "checks" | "runtime">>`:
  - Analyzes files in repo root to deduce language, dependency setup command, verification checks, and container/host runtime requirements.
- `async function inspectProject(input: string): Promise<Project>`:
  - Verifies local directory is Git repository toplevel, extracts branch, generates deterministic namespace, and configures toolchain.
- `async function autoConfigure(project: Project, commit = "HEAD"): Promise<void>`:
  - Re-evaluates toolchain from committed tree at a specified Git SHA without altering worktree files.

## Key Logic
1. **GitHub URL Sanitization & SSRF Defense (`githubUrl`)**:
   - Accepts standard HTTPS or SSH URLs (`git@<REDACTED_DOMAIN>:...`), normalizes to HTTPS.
   - Enforces `https:` protocol, `github.com` hostname, no username/password, no query/fragment/port.
   - Validates owner regex `^[a-z\d][a-z\d-]{0,38}$` and repo regex `^[a-z\d_.-]+$`, preventing option injection into Git CLI.
2. **Safe Clones & Concurrency Serialization (`RepositoryConnector`)**:
   - Deduplicates simultaneous clone requests for the same repository via an in-memory `clones: Map<string, Promise<Project>>`.
   - Clones into a temporary `.clone-<uuid>` directory using `-c protocol.file.allow=never clone --progress -- <url> <dest>`.
   - Cleanup guard: on failure, only deletes the temporary staging directory if it is strictly a `.clone-*` directory inside the managed repository root.
3. **Comprehensive Toolchain Detection (`detectToolchain`)**:
   - **Node.js / TypeScript**: Detects package manager (`pnpm-lock.yaml`, `yarn.lock`, `package.json#packageManager`), modern Yarn (@yarnpkg/cli-dist), generates non-interactive install commands (`npm ci --no-audit --no-fund`), and extracts non-watch test/typecheck/lint/build scripts.
   - **Maven**: Identifies `mvnw` wrapper, `mvn`, or configures fallback container `maven:3-eclipse-temurin-21`.
   - **Gradle**: Identifies `gradlew`, `gradle`, or container `gradle:8-jdk21`.
   - **Rust / Go**: `Cargo.toml` (`cargo fetch`/`cargo test`) / `go.mod` (`go mod download`/`go test`).
   - **CMake**: `CMakeLists.txt` (`cmake -S . -B build`, `ctest --no-tests=error`).
   - **.NET**: `global.json` SDK version extraction, `dotnet restore`/`dotnet test`.
   - **Python**: Prioritizes `uv` if installed, falls back to `python -m venv .venv`, installs dependencies and `pytest`.
4. **Deterministic Namespace**:
   - Projects get deterministic namespace `repo_${sha256(folder.toLowerCase()).slice(0, 20)}` for graph database isolation.

## Inputs, Outputs, Side Effects
- Inputs: Directory paths, GitHub URLs, `AbortSignal`.
- Outputs: `Project` objects, toolchain definitions.
- Side effects:
  - Filesystem: creates directories and clones repos in `<store>/repositories`.
  - Process: executes Git commands (`git clone`, `git ls-files`, `git rev-parse`, etc.).

## Dependencies on Other Project Files
- Imports: `execute`, `git`, `findExecutable` from `./process`, `Command`, `Project` from `./types`.
- Depended on by: `patchrecall/server/api.ts`, `patchrecall/server/workflow.ts`, `patchrecall/server/store.ts`.

## Invariants / Assumptions
- Local repositories must be at their Git `--show-toplevel` root.
- In container mode, missing host tools automatically fall back to curated official container images.

## Smells, Bugs, Dead Code, Security Concerns
- In `detectToolchain`, Python `.venv` activation paths are hardcoded to `.venv/Scripts/python.exe` on Windows and `.venv/bin/python` on POSIX; virtualenvs created outside standard paths would require manual settings configuration.

## Tests Covering It
- `patchrecall/tests/repositories.test.ts`
- `patchrecall/tests/workflow.test.ts`
- `patchrecall/tests/boundaries.test.ts`
