# Environment Example Configuration (`patchrecall/.env.example`)

## Purpose
Template documenting required and optional environment variables for AutomateCLI, including Google Gemini, Neo4j graph database, and HTTP server port.

## Variables Documented
- `GOOGLE_API_KEY`: Primary key for Google GenAI / Gemini (aliased to `GEMINI_API_KEY` for Aider).
- `OPENAI_API_KEY`: Optional fallback/alternative provider key.
- `NEO4J_URI`: Bolt database URI (e.g. `bolt://127.0.0.1:7687` or Aura).
- `NEO4J_USER`: Neo4j username (defaults to `neo4j`).
- `NEO4J_PASSWORD`: Neo4j password.
- `PORT`: HTTP port for server (default 3000).

## Invariants & Security
- Contains no active credentials or secret values.
- Explicit comment instructs user to copy to `.env.local` and never expose to UI.
