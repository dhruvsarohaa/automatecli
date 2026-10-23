# Source Manifest Generator (`work/refresh_manifest.py`)

## Purpose
Crawls `patchrecall/` source files, computes SHA-256 digests, and generates `outputs/patchrecall-source-manifest.json` while excluding build artifacts, caches, dependencies, and environment files.

## Key Logic
- Traverses `patchrecall/` recursively.
- Excludes directories: `node_modules`, `.engines`, `.next`, `.patchrecall`, `test-results`, `__pycache__`, `.git`, `.impeccable/review`.
- Excludes `.env*` (except `.env.example`), `.tsbuildinfo`, `.pyc`, and symlinks.
- Writes sorted array of `{ path, sha256 }` objects to `outputs/patchrecall-source-manifest.json`.

## Test Coverage
- None found (operational utility).


### Internal Functions
- `visit(directory)`: Recursive directory walker.
