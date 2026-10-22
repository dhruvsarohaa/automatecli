import "./env";
import { createServer } from "node:http";
import next from "next";
import { Store } from "./store";
import { Api } from "./api";

const port = Number(process.env.PORT || 3000);
const hostname = "127.0.0.1";
const origin = `http://${hostname}:${port}`;
const app = next({ dev: !process.argv.includes("--production"), hostname, port });
const store = new Store();
await store.load();
await app.prepare();
const api = new Api(store, origin);
await api.workflow.recoverInterrupted();
api.workflow.journal.start();
const handle = app.getRequestHandler();
const server = createServer((req, res) => {
  if (req.url?.startsWith("/api/")) void api.handle(req, res);
  else void handle(req, res);
});
server.requestTimeout = 1_800_000;
server.listen(port, hostname, () => console.log(`AutomateCLI ready at ${origin}`));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {
  for (const controller of api.workflow.controllers.values()) controller.abort();
  api.workflow.journal.stop();
  server.close(); void store.save().finally(() => process.exit(0));
});
