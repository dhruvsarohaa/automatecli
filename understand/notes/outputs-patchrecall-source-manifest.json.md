# Source Code Manifest (`outputs/patchrecall-source-manifest.json`)

## Purpose
Cryptographic manifest recording relative file paths and SHA-256 digests for all deliverable source files under `patchrecall/`.

## Structure & Invariants
- JSON array of `{ "path": "<relative-path>", "sha256": "<hex>" }` records.
- Excludes `.env.local`, `node_modules`, `.engines`, `.patchrecall`, build artifacts, and caches.
- Verified by `work/package_source.py` before producing zip archives.
