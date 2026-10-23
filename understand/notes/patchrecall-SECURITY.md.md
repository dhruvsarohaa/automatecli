# Security & Trust Boundaries (`patchrecall/SECURITY.md`)

## Purpose
Defines security architecture, trusted repository boundary, container isolation, and per-engine environment isolation rules.

## Core Security Boundaries
1. **Trusted Repository Boundary**: Users must connect trusted repositories because toolchain setup scripts (`npm`, `cargo`, `pip`) run repository-authored code.
2. **Container Mode**: When enabled, check commands run in Docker with `--cap-drop=ALL`, `--security-opt=no-new-privileges`, and resource limits.
3. **Minimal Per-Engine Environments**:
   - `projectEnvironment()`: Safe PATH only; strips API keys and database secrets.
   - `aiderEnvironment()`: Only coding model provider key.
   - `greptileEnvironment()`: Only `GREPTILE_API_KEY`.
   - `memoryEnvironment()`: Only `NEO4J_*` and embedding provider key.
   - `gitEnvironment()`: Non-interactive Git flags (`GIT_TERMINAL_PROMPT=0`).
