# Engine Setup Script (`patchrecall/scripts/setup-engines.mjs`)

## Purpose
Provisions isolated third-party engine environments in `patchrecall/.engines/`: installs Python 3.12, virtualenvs for `aider-chat==0.86.2` and `graphiti-core[google-genai]==0.31.1` via `uv`, installs `<REDACTED_EMAIL>` via npm, and generates `commands.json`.

## Public API / Logic
- `run(command, args)`: Spawns subprocesses synchronously with 15-minute timeout.
- `python(name)`: Returns platform-specific python binary path (`Scripts/python.exe` on Windows, `bin/python` on POSIX).
- Provisions:
  - `uv python install 3.12`
  - `.engines/aider` virtualenv + `pip install aider-chat==0.86.2`
  - `.engines/graphiti` virtualenv + `pip install graphiti-core[google-genai]==0.31.1`
  - `.engines/greptile` npm package + `npm install <REDACTED_EMAIL>`
- Generates `.engines/commands.json` mapping executable overrides.
- Updates `.patchrecall/state.json` settings directly if state exists.

## Inputs, Outputs, & Side Effects
- Downloads Python virtual environments and npm packages to `.engines/`.
- Overwrites `.engines/commands.json`.

## Test Coverage
- None found (operational bootstrap script).
