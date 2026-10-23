# patchrecall/server/api.ts

## Purpose
HTTP request router and controller for the backend API, securing endpoints against DNS rebinding and CSRF via strict host/origin validation, enforcing Zod request schemas, and dispatching operations to Workflow, Store, RepositoryConnector, and Engines.

## Exports / Public API
- `function localRequestAllowed(req: Pick<IncomingMessage, "headers" | "method">, origin: string): boolean`:
  - Security check verifying `Host` matches expected local origin host, and `Origin` header matches local origin on mutating requests.
- `function lightweightState(data: StoreData): StoreData`:
  - Prunes large strings (diffs and full command logs) from `StoreData` to optimize polling bandwidth.
- `class Api`:
  - `workflow: Workflow`
  - `repositories: RepositoryConnector`
  - `constructor(public store: Store, public origin: string, workflow?: Workflow)`
  - `async health(): Promise<EngineStatus[]>`: Executes health checks across Git, repair engine, review engine, and memory engine.
  - `async handle(req: IncomingMessage, res: ServerResponse): Promise<void>`: Request router and dispatcher.

## Key Logic
1. **Host & Origin Validation (Anti-DNS-Rebinding & Anti-CSRF)**:
   - `localRequestAllowed`:
     - Checks `req.headers.host === new URL(origin).host`.
     - Rejects non-local DNS rebinding attempts.
     - For `POST` requests, requires `req.headers.origin === origin` and `Content-Type: application/json`.
2. **Input Payload Validation via Zod**:
   - `command`: max length 1000, max 60 args.
   - `settingsSchema`: validates engine commands, providers, models, retry bounds (`maxAttempts` 1-5, `timeoutSeconds` 30-1800), and optional `engineRegistry`.
   - `projectSchema`: bounds name length, max 8 setup commands, max 8 check commands.
   - Request body size cap: throws error if request exceeds 100,000 characters.
3. **Route Handlers**:
   - `GET /api/state` & `GET /api/state/lightweight`: Full vs lightweight JSON state.
   - `GET /api/engines` / `/api/engines/attribution`: Lists registered adapters, attribution metadata, and third-party notices.
   - `GET /api/runs/:id`: Fetches complete run details.
   - `GET /api/runs/:id/patch`: Downloads `candidate.patch` file as attachment.
   - `GET /api/memory/journal`: Summary of write-ahead journal records and sync status.
   - `GET /api/environment`: Reports existence of `.env.local` and presence of credential keys (`GOOGLE_API_KEY`, `OPENAI_API_KEY`, `NEO4J_URI`, `NEO4J_PASSWORD`).
   - `POST /api/health`: Evaluates engine readiness and accounts.
   - `POST /api/settings`: Validates and saves global settings.
   - `POST /api/projects`: Connects repository via local directory path or GitHub clone URL (supports disconnect abort).
   - `POST /api/projects/:id/prepare`: Re-evaluates readiness and toolchain auto-configuration.
   - `POST /api/projects/:id`: Updates repository settings (commands, runtime mode, container image).
   - `POST /api/runs`: Launches a new repair run with task description.
   - `POST /api/runs/:id/action`: Dispatches `"fix"`, `"remember"`, `"finish"`, or `"cancel"` actions.
   - `POST /api/memory`: Semantic search against Graphiti knowledge graph.
   - `POST /api/memory/sync`: Forces flush of pending memory journal entries.
   - `POST /api/memory/delete`: Deletes a memory fact edge and records a tombstone.

## Inputs, Outputs, Side Effects
- Inputs: Node HTTP `IncomingMessage` streams.
- Outputs: JSON HTTP responses via `ServerResponse`.
- Side effects: Modifies in-memory and persistent `StoreData`, spawns worktrees, invokes external APIs/engines.

## Dependencies on Other Project Files
- Imports: `Store`, `root` from `./store`, `execute`, `redact` from `./process`, `RepositoryConnector`, `autoConfigure` from `./projects`, `checkReadiness` from `./readiness`, `Workflow` from `./workflow`, `greptileAccountReady` from `./review`, `getDefaultRegistry` from `./engines`, types.
- Depended on by: `patchrecall/server/index.ts`.

## Invariants / Assumptions
- All API mutations must come from the same origin (`origin` parameter, e.g. `http://localhost:3000`).
- Responses always send `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- Error messages are scrubbed of secrets via `redact()`.

## Smells, Bugs, Dead Code, Security Concerns
- `body()` accumulates request text into memory; bounded to 100,000 characters to prevent DoS.

## Tests Covering It
- `patchrecall/tests/boundaries.test.ts`
- `patchrecall/tests/workflow.test.ts`
- `patchrecall/tests/engines.test.ts`
