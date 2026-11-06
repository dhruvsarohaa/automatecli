# patchrecall/server/memory-journal.ts

## Purpose
Implements an atomic write-ahead journal (WAL) for memory persistence and synchronization to Graphiti / Neo4j. Guarantees zero data loss during network/service outages, isolates diagnostic failures into separate namespaces, quarantines corrupt records, and provides automatic exponential backoff retries.

## Exports / Public API
- `class MemoryJournal`:
  - `constructor(private store: Store, private engine: () => MemoryEngine)`
  - `get directory: string`: Path to `<store-root>/memory-journal`.
  - `get quarantineDirectory: string`: Path to `<store-root>/memory-journal/quarantine`.
  - `async reconcile(): Promise<void>`: Re-publishes all on-disk journal receipts into in-memory store runs.
  - `async capture(run: Run, kind: MemoryReceipt["kind"], note?: string, options?: { signal?: AbortSignal; defer?: boolean }): Promise<MemoryReceipt>`: Generates deterministic UUID receipt, atomically writes to disk, redacts secrets, and attempts sync.
  - `async entries(): Promise<Entry[]>`: Reads and schema-validates all journal entries on disk, auto-quarantining invalid files.
  - `async summary(): Promise<{ saved: number; pending: number; records: any[] }>`: Returns aggregate sync counts and receipt records.
  - `async flush(force?: boolean): Promise<{ saved: number; pending: number; records: any[] }>`: Retries pending syncs with backoff (capped at 8 attempts unless `force=true`).
  - `start(): void`: Boots background timer syncing every 60s (unreferenced).
  - `stop(): void`: Clears background interval timer.

## Key Logic
1. **Deterministic Receipt Id Generation**:
   - SHA-256 hash of `[run.id, run.attempt, run.reviewedSha || run.snapshotId, classification, status:error, note]`.
   - Formats hash into a compliant UUID string. Prevents duplicate journal entries for the same execution attempt.
2. **Honest Namespace & Fact Classification**:
   - Enforces verification rule: `verified = kind !== "diagnostic" && Boolean(run.reviewedSha) && run.checks.length > 0 && run.checks.every(checkPassed) && run.findings.length === 0`.
   - If ANY check failed, findings exist, or reviewedSha is missing, classification is forced to `"diagnostic"`.
   - Verified entries write to `project.namespace`; unverified/diagnostic entries write to `${project.namespace}__diagnostics`.
3. **Atomic Write-Ahead Durability**:
   - Every entry is serialized, redacted via `redact()`, and written to `<id>.json.tmp`.
   - Calls `handle.sync()` (fsync) before atomic rename to `<id>.json`.
   - The on-disk entry is saved BEFORE calling any external service (Graphiti/Neo4j).
4. **Resilient Synchronization & Exponential Backoff**:
   - Deduplicates active syncs via `this.active: Set<string>`.
   - Replays Graphiti `remember` request with timeout clamped to 90s.
   - On error: computes backoff `Date.now() + min(3600000, 30000 * 2^min(attempts, 7))` and stores redacted error string.
5. **Schema Validation & Quarantine**:
   - `isValidEntry` verifies UUID formatting, file name correspondence (`${r.id}.json`), valid kinds (`"outcome"`, `"accepted"`, `"diagnostic"`), and nested structures.
   - Corrupt or malformed files are moved to `quarantine/<name>` and accompanied by `<name>.recovery.json` noting quarantine timestamp and reason.

## Inputs, Outputs, Side Effects
- Inputs: `Run`, `Project`, `Settings`, memory engine instances.
- Outputs: `MemoryReceipt`, summary objects.
- Side effects:
  - Filesystem: writes, syncs, renames, and moves files in `.patchrecall/memory-journal`.
  - Network / Subprocess: invokes Graphiti Python bridge via `engine.request()`.
  - Mutates `Store` runs and persists `store.json`.

## Dependencies on Other Project Files
- Imports: `MemoryReceipt`, `Project`, `Run`, `Settings` from `./types`, `MemoryEngine` from `./memory`, `Store` from `./store`, `redact` from `./process`, `checkPassed` from `./diagnostics`.
- Depended on by: `patchrecall/server/workflow.ts`, `patchrecall/server/api.ts`, `patchrecall/server/index.ts`.

## Invariants / Assumptions
- Diagnostic runs must NEVER contaminate the primary project namespace.
- Journal files must be strictly named `<uuid>.json`.
- Fsync must succeed before network communication is initiated.

## Smells, Bugs, Dead Code, Security Concerns
- If Graphiti is down indefinitely, pending receipts accumulate on disk; capped at 8 automatic attempts to prevent runaway CPU/network hammering until user explicitly calls flush/retry.

## Tests Covering It
- `patchrecall/tests/workflow.test.ts`
- `patchrecall/tests/store.test.ts`
- `patchrecall/tests/boundaries.test.ts`
