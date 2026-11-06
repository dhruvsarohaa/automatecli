# patchrecall/tests/store.test.ts

## Purpose
Unit test suite verifying Store concurrency locking, dead PID reclamation, corruption quarantine, backup restoration, schema validation, and rotating backup retention.

## Exports / Public API
- Test suite running under `node:test`.

## Key Logic
1. **Advisory File Lock & Dead PID Reclamation**:
   - Asserts lock file existence while acquired and removal on release.
   - Writes fake dead PID (`999999`) into lock file; verifies subsequent `store.load()` reclaims lock immediately without timing out.
2. **Corruption Quarantine & Auto-Healing**:
   - Saves valid state to produce initial backup.
   - Overwrites `state.json` with invalid JSON.
   - Reloads Store; asserts corrupt state is renamed to `state.corrupt-<timestamp>.json` and data is restored from `backups/`.
3. **Schema Validation**:
   - Tests `validateStoreSchema` requires `{ settings, projects, runs }`.
4. **Backup Rotation & Pruning**:
   - Performs 7 consecutive saves.
   - Verifies that `backups/` directory retains at most 5 backups (`pruneBackups(5)`).

## Inputs, Outputs, Side Effects
- Inputs: Temporary directories.
- Outputs: Test assertions.
- Side effects: Writes, corrupts, and renames files in OS temporary directories.

## Dependencies on Other Project Files
- Imports: `Store`, `defaults`, `validateStoreSchema` from `../server/store`.

## Invariants / Assumptions
- Store corruption must never cause unrecoverable crashes if a valid backup exists.

## Smells, Bugs, Dead Code, Security Concerns
- None.

## Tests Covering It
- Self-executing via `npm test`.
