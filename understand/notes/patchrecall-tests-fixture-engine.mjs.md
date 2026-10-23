# patchrecall/tests/fixture-engine.mjs

## Purpose
Deterministic CLI script acting as a mock subprocess binary simulating both Aider and Greptile during automated workflow tests, verifying input flag contracts and editing files deterministically.

## Exports / Public API
- Node.js script executed via CLI (`node fixture-engine.mjs <role> [...args]`).
- Roles supported: `"aider" | "greptile"`.

## Key Logic
1. **Aider Simulation (`role === "aider"`)**:
   - Handles `--version` check.
   - Reads `--message-file` and `--read` paths.
   - Asserts memory context (`"Use named exports"`) and baseline diagnostic evidence (`"Observed baseline evidence"`) are present in input files.
   - Edits `sum.mjs` in current working directory based on task requirements, simulating repair loops.
2. **Greptile Simulation (`role === "greptile"`)**:
   - Writes noise to stderr to prove stderr logs do not break JSON stdout parsing.
   - Handles `whoami` and `config` readiness subcommands.
   - Emits invalid JSON or malformed schemas when requested by negative test cases (`invalid-json`, `unknown-schema`).
   - Evaluates whether `sum.mjs` contains regression comment; returns finding or clean review accordingly.

## Inputs, Outputs, Side Effects
- Inputs: CLI flags (`--message-file`, `--read`, `whoami`, etc.).
- Outputs: Formatted JSON or text on stdout.
- Side effects: Writes/modifies `sum.mjs` in current working directory.

## Dependencies on Other Project Files
- Used by: `patchrecall/tests/workflow.test.ts`.

## Invariants / Assumptions
- Does not call external APIs or LLMs; completely deterministic.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- `patchrecall/tests/workflow.test.ts`.
