import "./env";
import { createServer } from "node:http";
import next from "next";
import { Store } from "./store";
import { Api, applySecurityHeaders } from "./api";
import { loadCredentials } from "./credentials";
import { redact } from "./process";

const port = Number(process.env.PORT || 3000);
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
server.listen(port, hostname, () => console.log(`AutomateCLI ready at ${origin}`));
let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Shutdown requested: ${signal}`);
  api.intelligence.stop();
  api.workflow.stopAdmitting();
  server.close();
  void api.shutdown().then(() => process.exit(0), error => { console.error("Shutdown could not flush local state:", redact((error as Error).message)); process.exit(1); });
});
process.on("uncaughtExceptionMonitor", error => console.error("Process terminating after an uncaught error:", redact(error.message)));
process.on("exit", code => console.log(`AutomateCLI process exit: ${code}`));
