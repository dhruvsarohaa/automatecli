# patchrecall/tests/diagnostics.test.ts

## Purpose
Unit test suite verifying deterministic diagnostic observation extraction across multi-language compiler outputs (TypeScript, Python, Maven/Java, Go, Rust, URIs, Windows paths) and subprocess error reporting.

## Exports / Public API
- Test suite running under `node:test`.

## Key Logic
1. **Multi-Toolchain Pattern Matching**:
   - Tests extraction of exact file path, line number, column number, output line, and source text across 7 real-world toolchain error formats.
2. **Anti-Hallucination Invariants**:
   - Tests that unstructured or passing output returns 0 observations.
   - Tests that URLs (`https://...`) are not mistaken for local files.
   - Verifies 80-item observation cap.
3. **Subprocess Failure Evidence**:
   - Asserts timed-out subprocesses retain partial stderr/stdout inside `CommandExecutionError.result` without faking exit code 0.
   - Asserts non-existent executable reports `code: null`.

## Inputs, Outputs, Side Effects
- Inputs: Sample compiler strings, spawned Node scripts.
- Outputs: Test assertions.
- Side effects: None.

## Dependencies on Other Project Files
- Imports: `extractObservations` from `../server/diagnostics`, `CommandExecutionError`, `execute` from `../server/process`.

## Invariants / Assumptions
- Output lines are preserved exactly as observed without fabrication.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- Self-executing via `npm test`.
