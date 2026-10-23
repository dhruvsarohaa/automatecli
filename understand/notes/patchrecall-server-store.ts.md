# patchrecall/server/store.ts

## Purpose
Core persistence and state management layer for AutomateCLI / PatchRecall, providing ACID-like atomic writes, cross-process advisory file locking with stale PID reclamation, schema validation, corruption quarantine, and rotating automated backups.

## Exports / Public API
- `const root: string`: Auto-detected base directory for application assets and Python bridges.
- `function getDataRoot(): string`: Returns data path resolved from `PATCHRECALL_DATA_DIR` or `<root>/.patchrecall`.
- `const dataRoot: string`: Default data storage path.
- `function defaults(): Settings`: Generates default application settings, dynamically locating binaries in `.engines/` and overlaying `.engines/commands.json`.
- `function validateStoreSchema(data: unknown): data is StoreData`:
  - Runtime type guard validating presence of `settings`, `projects` array, and `runs` array.
- `class Store`:
  - `directory: string`
  - `data: StoreData`
  - `get lockFile: string`: Path to `.store.lock`.
  - `get stateFile: string`: Path to `state.json`.
  - `get backupsDir: string`: Path to `backups`.
  - `async acquireLock(timeoutMs?: number): Promise<() => Promise<void>>`: Acquires exclusive file lock with dead PID detection.
  - `async load(): Promise<void>`: Locks, loads, validates, recovers interrupted runs, and restores from backup if corrupted.
  - `async listBackups(): Promise<string[]>`: Lists backup filenames sorted descending by age.
  - `async restoreLatestBackup(): Promise<boolean>`: Restores most recent valid backup.
  - `save(): Promise<unknown>`: Serializes write requests through promise queue, locks, writes atomically, and creates rotating backup.

## Key Logic
1. **Advisory File Lock & Dead PID Reclamation (`acquireLock`)**:
   - Uses `open(lockFile, "wx")` for atomic creation, writing JSON with `{ pid, createdAt }`.
   - On `EEXIST`, checks if owning PID is alive via `process.kill(pid, 0)`:
     - If PID is dead or lock age exceeds 30,000 ms, unlinks stale lock and retries immediately.
     - Otherwise polls every 50 ms up to `timeoutMs` (5s default).
2. **Crash Recovery during Load (`load`)**:
   - Inspects all runs in persistent state: any run left in `status: "running"` is converted to `status: "blocked"` with explanation: `"The application stopped during this run. Its worktree and evidence were preserved. Start a new run to continue."`
3. **Atomic File Write & Backup Rotation (`saveInternal`)**:
   - Writes serialized state to temporary file `state-<pid>-<time>.tmp` with mode `0o600`.
   - Calls `handle.sync()` (fsync) before atomic rename to `state.json`.
   - Copies `state.json` to `backups/state-<timestamp>.json`.
   - Retains 5 newest backups, pruning older files (`pruneBackups(5)`).
4. **Corruption Quarantine & Auto-Healing (`quarantineCorruptState`)**:
   - If `state.json` is malformed JSON or fails `validateStoreSchema`, renames it to `state.corrupt-<timestamp>.json`.
   - Iterates through `backups/` in reverse chronological order to find the latest valid backup. If none exists, resets to empty defaults.

## Inputs, Outputs, Side Effects
- Inputs: `PATCHRECALL_DATA_DIR` env var, filesystem state files.
- Outputs: In-memory `StoreData` structure.
- Side effects:
  - Filesystem: creates/unlinks `.store.lock`, writes `state.json`, manages `backups/` directory.

## Dependencies on Other Project Files
- Imports: `./env`, `Settings`, `StoreData` from `./types`.
- Depended on by: `patchrecall/server/workflow.ts`, `patchrecall/server/memory-journal.ts`, `patchrecall/server/api.ts`, `patchrecall/server/index.ts`.

## Invariants / Assumptions
- State file permissions are restricted to `0o600`.
- Only one process may modify `state.json` at a time.
- All writes are serialized via in-memory `tail` queue and filesystem lock.

## Smells, Bugs, Dead Code, Security Concerns
- PID recycling in high-churn OS environments could theoretically collide with an active PID, but 30-second lock age ceiling bounds this window.

## Tests Covering It
- `patchrecall/tests/store.test.ts` (explicitly tests concurrent writes, stale lock reclamation, corruption quarantine, schema validation, and backup rotation).
