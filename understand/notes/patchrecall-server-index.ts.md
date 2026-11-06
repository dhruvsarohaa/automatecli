# patchrecall/server/index.ts

## Purpose
Main server entry point bootstrapping the custom Node.js HTTP server, Next.js frontend application, persistent store, API request router, background journal daemon, and graceful shutdown handlers on `127.0.0.1`.

## Exports / Public API
- Executable entry point (`tsx server/index.ts` or `tsx server/index.ts --production`).
- No public function or class exports (application bootstrapper).

## Key Logic
1. **Host Binding & Security**:
   - Binds strictly to `hostname = "127.0.0.1"` (loopback only, never wildcard `0.0.0.0`) on `PORT` (default 3000).
   - Generates trusted `origin = "http://127.0.0.1:<port>"`.
2. **Startup Sequence**:
   - Imports `./env` to load environment variables.
   - Instantiates `Store` and calls `await store.load()` (acquires lock, checks schema, quarantines corruption, restores backups, resets interrupted runs).
   - Prepares Next.js engine (`await app.prepare()`).
   - Instantiates `Api(store, origin)` and `Workflow`.
   - Recovers interrupted runs (`await api.workflow.recoverInterrupted()`).
   - Starts memory journal background timer (`api.workflow.journal.start()`).
3. **HTTP Server & Routing**:
   - Creates HTTP server routing all `/api/*` paths to `api.handle(req, res)`.
   - Routes all other paths (UI, static assets, Next.js routes) to Next.js request handler `handle(req, res)`.
   - Configures server request timeout: `server.requestTimeout = 1_800_000` ms (30 minutes).
4. **Graceful Shutdown**:
   - Listens on `SIGINT` and `SIGTERM`.
   - Aborts all active run controllers (`controller.abort()`).
   - Stops journal background sync timer.
   - Closes server and calls `store.save()` before `process.exit(0)`.

## Inputs, Outputs, Side Effects
- Inputs: `PORT`, `process.argv` (`--production`), `.env` files.
- Outputs: Listens on HTTP port; console logs `"AutomateCLI ready at http://127.0.0.1:3000"`.
- Side effects: Initializes file locks, Next.js compiler, background timers, OS signal handlers.

## Dependencies on Other Project Files
- Imports: `./env`, `Store` from `./store`, `Api` from `./api`.
- Depended on by: `patchrecall/package.json` (`npm run dev`, `npm start`).

## Invariants / Assumptions
- Must bind strictly to `127.0.0.1` for local safety.
- Store must be loaded and crash-recovered before HTTP traffic is admitted.

## Smells, Bugs, Dead Code, Security Concerns
- Node top-level await is used throughout, requiring ESM execution (`"type": "module"`).

## Tests Covering It
- `patchrecall/tests/boundaries.test.ts`
- `patchrecall/tests/workflow.test.ts`
