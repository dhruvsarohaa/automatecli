# Source Packaging Script (`work/package_source.py`)

## Purpose
Packages application source files from `patchrecall/` into `outputs/patchrecall-source.zip`, strictly validating SHA-256 hashes against `outputs/patchrecall-source-manifest.json` and asserting zero credential leakage.

## Key Logic
1. Reads `outputs/patchrecall-source-manifest.json`.
2. For each entry in manifest, verifies target path is relative to `patchrecall/` and SHA-256 matches disk contents.
3. Compresses entries into `outputs/patchrecall-source.zip` using `zipfile.ZIP_DEFLATED`.
4. Adds verification reports: `repository-audit.md`, `patchrecall-verification.md`, `patchrecall-source-manifest.json`.
5. Asserts `archive.testzip() is None` and verifies no `.env.local`, `node_modules`, `.engines/`, or `.patchrecall/` paths are included.

## Test Coverage
- None found (build script).
