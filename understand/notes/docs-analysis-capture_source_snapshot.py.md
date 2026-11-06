# Source Snapshot Capture Script (`docs/analysis/capture_source_snapshot.py`)

## Purpose
Captures file paths, line counts, and SHA-256 hashes for all application source files, outputting `docs/analysis/source_snapshot.json`.


## Exported Functions
- `fingerprint(path)`: Computes SHA-256 hash.
