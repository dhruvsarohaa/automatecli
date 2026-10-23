# patchrecall/python/memory_bridge.py

## Purpose
Python subprocess bridge between AutomateCLI's Node.js backend and the Graphiti knowledge graph engine backed by Neo4j, exposing health verification, episodic memory ingestion, semantic search, and fact deletion over stdin/stdout.

## Exports / Public API
- `def required(name: str) -> str`: Fetches an environment variable or raises a descriptive `ValueError`.
- `async def main(request: dict) -> dict | list`: Async core dispatching `"health"`, `"search"`, `"remember"`, and `"delete"` operations using `graphiti_core` and `neo4j`.
- CLI Entry Point (`__main__`): Reads JSON from `sys.stdin`, runs `main`, and prints `PATCHRECALL_RESULT={"ok": bool, ...}` to `sys.stdout`.

## Key Logic
1. **Telemetry & Setup**: Sets `os.environ["GRAPHITI_TELEMETRY_ENABLED"] = "false"` immediately to prevent telemetry leakage.
2. **Configuration Validation**:
   - Requires `NEO4J_URI` and `NEO4J_PASSWORD`.
   - Defaults `NEO4J_USER` to `"neo4j"`.
   - Infers `NEO4J_DATABASE` from Neo4j Aura URI hostname if unspecified, else `"neo4j"`.
   - Requires `GOOGLE_API_KEY` (if `memoryProvider == "gemini"`) or `OPENAI_API_KEY` (if `"openai"` or `"compatible"`).
   - Validates that `memoryModel`, `embeddingModel`, and `rerankerModel` are present in settings.
3. **Health Check (`operation: "health"`)**:
   - Uses `neo4j.AsyncGraphDatabase.driver` with 5s connection timeout to call `verify_connectivity()`.
   - If `request.probeWrite` is true, executes Cypher `CREATE (n:ReadinessProbe {id: $id, created_at: datetime()}) DELETE n` to verify write permissions.
4. **Client Initialization**:
   - Provider `"gemini"`: initializes `GeminiClient`, `GeminiEmbedder` (768 dimensions), `GeminiRerankerClient`.
   - Provider `"openai"` or `"compatible"`: initializes `OpenAIClient` or `OpenAIGenericClient`, `OpenAIEmbedder`, `OpenAIRerankerClient`.
   - Connects `Graphiti` with `Neo4jDriver` (max 2 coroutines).
5. **Search (`operation: "search"`)**:
   - Scopes query to `namespace` or `namespace + "__diagnostics"`.
   - Fetches active `:FactTombstone` records from Neo4j to filter out soft-deleted facts alongside client-provided tombstones.
   - Searches top 12 facts via `graph.search(query, group_ids=[scope], num_results=12)`.
   - Filters out invalid (`invalid_at is not None`) and tombstoned facts.
   - Returns up to 8 facts with explicit provenance (`accepted` if "accepted" is in episode name, else `checked`).
6. **Remember (`operation: "remember"`)**:
   - If `episodeId` is supplied and missing from Neo4j, creates initial `EpisodicNode`.
   - Adds episode to Graphiti with custom extraction instructions prohibiting hallucination of verified solutions from diagnostic failures.
7. **Delete (`operation: "delete"`)**:
   - Fetches `EntityEdge` by UUID, ensures `edge.group_id` matches repo namespace (cross-tenant isolation), and deletes it.
   - Merges a `:FactTombstone` record into Neo4j for durability.

## Inputs, Outputs, Side Effects
- Inputs: JSON payload on `sys.stdin`.
- Outputs: `PATCHRECALL_RESULT={"ok": true, "data": ...}` or `PATCHRECALL_RESULT={"ok": false, "error": "..."}` on `sys.stdout`.
- Side effects:
  - Connects to remote/local Neo4j database.
  - Calls Google Gemini or OpenAI LLM/embedding APIs.
  - Modifies Neo4j graph nodes and edges.

## Dependencies on Other Project Files
- Called by: `patchrecall/server/engines/graphiti.ts` and `patchrecall/server/process.ts` via Python subprocess.
- Relies on installed Python packages in `.engines/graphiti`: `graphiti_core` (0.31.1), `neo4j` (6.4.1), Google / OpenAI clients.

## Invariants / Assumptions
- Output MUST be formatted on stdout starting with `PATCHRECALL_RESULT=` for Node.js parsing.
- Diagnostics are strictly scoped to `namespace + "__diagnostics"` to prevent mixing diagnostic failures into approved solutions.
- Graph driver is always closed in a `finally` block.

## Smells, Bugs, Dead Code, Security Concerns
- `GraphDatabase.driver` does not sanitize URI; malicious input in env could potentially trigger SSRF if not bounded.
- Subprocess stdout parsing depends on single-line `PATCHRECALL_RESULT=` token; multi-line logs could interfere if not handled carefully by parent process.

## Tests Covering It
- `patchrecall/tests/engines.test.ts`
- `patchrecall/tests/workflow.test.ts`
- Direct verification scripts: `docs/analysis/reproduce_graphiti_contract.py`
