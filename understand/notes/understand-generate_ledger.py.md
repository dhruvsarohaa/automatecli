# Ledger Generation Script (`understand/generate_ledger.py`)

## Purpose
Scans Git tracked (`git ls-files`) and untracked non-ignored files (`git status --porcelain -uall`) to build the initial `understand/LEDGER.md` inventory table with categories, lines, status, and exclusion rationale.

## Public API / Functions
- `main()`: Orchestrates git subprocess calls, inventory compilation, classification, and markdown file generation.
- `get_lines(p)`: Counts lines in a file safely with UTF-8 decoding.
- `get_category(r)`: Sorts files into priority categories (contracts -> core -> adapters -> UI -> tests -> scripts/config/docs).

## Dependencies & Dependents
- Subprocess: `git rev-parse HEAD`, `git status --short`, `git ls-files`, `git status --porcelain -uall`.
- Used to construct `understand/LEDGER.md`.

## Test Coverage
- None found (operational script).
