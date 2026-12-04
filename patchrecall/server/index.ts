import "./env";
import { createServer } from "node:http";
import next from "next";
import { Store } from "./store";
import { Api, applySecurityHeaders, listenPort } from "./api";
import { loadCredentials } from "./credentials";
import { redact } from "./process";

const port = listenPort(process.env.PORT);
const hostname = "127.0.0.1";
const origin = `http://${hostname}:${port}`;
const app = next({ dev: !process.argv.includes("--production"), hostname, port });
const store = new Store();
await store.load();
await loadCredentials(store.directory);
if (store.recovery) console.warn("Local state restored from backup:", store.recovery.restoredFrom, store.recovery.reason);
await app.prepare();
const api = new Api(store, origin);
await api.recoverPublications();
await api.workflow.recoverInterrupted();
api.workflow.journal.start();
api.intelligence.start(() => api.workflow.busy());
for (const project of store.data.projects) void api.intelligence.ensure(project).catch(() => {});
const handle = app.getRequestHandler();
const server = createServer((req, res) => {
  const started = Date.now();
  res.once("finish", () => { if (Date.now() - started > 2000) console.warn("Slow local request:", req.method, req.url?.split("?")[0], res.statusCode, `${Date.now() - started}ms`); });
  applySecurityHeaders(res);
  // The API only trusts its exact origin, so send localhost pages to it instead of loading a page whose calls are refused.
  if (req.headers.host === `localhost:${port}` && !req.url?.startsWith("/api/") && (req.method === "GET" || req.method === "HEAD")) {
    res.writeHead(307, { location: `${origin}${req.url || "/"}` });
    res.end();
    return;
  }
  if (req.url?.startsWith("/api/")) void api.handle(req, res);
  else void handle(req, res);
});
server.requestTimeout = 1_800_000;
server.on("error", error => {
  console.error((error as NodeJS.ErrnoException).code === "EADDRINUSE" ? `Port ${port} is already in use. Stop the other AutomateCLI or set PORT to a free port.` : `The local server failed: ${redact((error as Error).message)}`);
  process.exit(1);
});
server.listen(port, hostname, () => console.log(`AutomateCLI ready at ${origin}`));
let shuttingDown = false;
const SHUTDOWN_DEADLINE_MS = 60_000;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {
  if (shuttingDown) {
    // A second Ctrl+C means the first one is stuck. State that was already saved is intact; only changes since the last save are lost.
    console.error("Second shutdown request: exiting without waiting for running work to finish.");
    process.exit(1);
  }
  shuttingDown = true;
  console.log(`Shutdown requested: ${signal}`);
  // Without a deadline one stuck tool process keeps the app (and its lock on the data directory) alive after Ctrl+C.
  setTimeout(() => { console.error(`Shutdown did not finish within ${SHUTDOWN_DEADLINE_MS / 1000} seconds; exiting.`); process.exit(1); }, SHUTDOWN_DEADLINE_MS).unref();
  api.intelligence.stop();
  api.workflow.stopAdmitting();
  server.close();
  server.closeIdleConnections();
  void api.shutdown().then(() => process.exit(0), error => { console.error("Shutdown could not flush local state:", redact((error as Error).message)); process.exit(1); });
});
process.on("uncaughtExceptionMonitor", error => console.error("Process terminating after an uncaught error:", redact(error.message)));
process.on("exit", code => console.log(`AutomateCLI process exit: ${code}`));
