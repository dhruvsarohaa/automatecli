# AutomateCLI User Guide & Manual (`patchrecall/README.md`)

## Purpose
Comprehensive user manual and operating guide for AutomateCLI, covering setup, repository connection, readiness checks, command configuration, run lifecycle, memory journal, and verification commands.

## Key Guidance
- Start instructions: `npm ci`, `npm run setup:engines`, `npm run dev`.
- Connection modes: GitHub URL (HTTPS, normalized) or Local folder.
- 7-step run progression: Prepare -> Diagnose -> Recall -> Repair -> Test -> Review -> Retain and accept knowledge.
- Security: loopback binding (`127.0.0.1:3000`), Host/Origin validation, subprocess credential stripping (`projectEnvironment()`).
- Memory journal: local fsynced WAL under `.patchrecall/memory-journal/` before Graphiti sync, separate `__diagnostics` namespace.
