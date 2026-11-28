import { Pool } from "pg";
import { writeFile } from "node:fs/promises";
import { PostgresDispatcher, DurableWorker } from "../../server/dispatch";

const connection = process.env.DISPATCH_TEST_DATABASE_URL, marker = process.env.DISPATCH_TEST_MARKER, workerId = process.env.DISPATCH_TEST_WORKER;
if (!connection || !marker || !workerId) throw Error("Disposable dispatch termination fixture configuration is required.");
const pool = new Pool({ connectionString: connection, max: 2, connectionTimeoutMillis: 5000 });
pool.on("error", () => {});
const dispatcher = new PostgresDispatcher(pool);
const worker = new DurableWorker(dispatcher, workerId, {
  supports: () => true,
  async execute(claim, control) {
    await control.emit({ type: "progress", phase: "edit", message: "Synthetic worker reached a durably recorded edit boundary; no source/model execution." });
    await writeFile(marker!, JSON.stringify({ jobId: claim.jobId, attemptId: claim.attemptId, pid: process.pid }), { flag: "wx" });
    await new Promise<void>((resolve, reject) => { if (control.signal.aborted) reject(control.signal.reason); else control.signal.addEventListener("abort", () => resolve(), { once: true }); });
    return { outcome: "failed", stopped: true };
  },
  async stop() { return { stopped: true }; },
}, { pollMilliseconds: 50 });
try { await worker.run(); } finally { await worker.close(); await pool.end(); }
