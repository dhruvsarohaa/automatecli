# Execution Prerequisites & Environment Inventory (`patchrecall/needed.md`)

## Purpose
Exhaustive checklist of machine requirements, credentials, engine installations, supported toolchain detection rules, and verification limitations updated as of 22 October 2026.

## Key Inventory & Constraints
- Installed tools: Node.js 24, Git, uv, Python 3.12, Aider 0.86.2, Graphiti 0.31.1, Greptile CLI 3.6.2.
- Live observations: Gemini 3.7 Flash returned HTTP 503; Docker was absent; Neo4j Aura passed queries; 768-dim embeddings passed.
- Credentials breakdown: `GOOGLE_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `NEO4J_*`, Greptile CLI credentials.
- Invariants: candidate worktrees exclude original local WIP edits; memory uses WAL; diagnostic failures are separated from verified conventions.
