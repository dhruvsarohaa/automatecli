import { Pool } from "pg";
import { randomBytes } from "node:crypto";
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cp, lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { arch, platform, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export type TestPostgres = {
  adminPool: Pool;
  connectionString: string;
  databaseDir: string;
  version: string;
  createRolePool(roleName: string, grantRole?: "automatecli_app" | "automatecli_worker" | "automatecli_secrets" | "automatecli_artifacts" | "automatecli_publisher" | "automatecli_meter" | "automatecli_runner" | "automatecli_identity"): Promise<Pool>;
  stop(): Promise<void>;
  close(): Promise<void>;
};

async function nativeBinaries(): Promise<{ initdb: string; postgres: string; pg_ctl: string }> {
  const system = platform() === "win32" ? "windows" : platform();
  return import(`@embedded-postgres/${system}-${arch()}`);
}

async function runNative(command: string, args: string[], timeout: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile(command, args, { windowsHide: true, timeout, maxBuffer: 128 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${path.basename(command)} failed: ${stdout}\n${stderr}`, { cause: error }));
      else resolve();
    });
  });
}

async function unusedLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a loopback port for PostgreSQL integration tests.");
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

/** Real native PostgreSQL, isolated from any installed service and stopped by the caller's cleanup hook. */
export async function startTestPostgres(backup?: Pick<TestPostgres, "databaseDir" | "connectionString">): Promise<TestPostgres> {
  const binaries = await nativeBinaries();
  const port = await unusedLoopbackPort();
  const tempRoot = await realpath(tmpdir());
  const password = backup ? new URL(backup.connectionString).password : randomBytes(24).toString("hex");
  if (!/^[a-f0-9]{48}$/.test(password)) throw new Error("Expected an owned test PostgreSQL credential.");
  const directory = await mkdtemp(path.join(tempRoot, "automatecli-postgres-test-"));
  const databaseDir = path.join(directory, "cluster");
  const logs: string[] = [];
  const capture = (message: Buffer | string) => {
    logs.push(String(message).slice(-4_096));
    if (logs.length > 100) logs.shift();
  };
  const connectionString = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  const pools: Pool[] = [];
  let server: ChildProcess | undefined;
  let closing: Promise<void> | undefined, stopping: Promise<PromiseRejectedResult | undefined> | undefined;
  const stopAtExit = () => {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    try { execFileSync(binaries.pg_ctl, ["stop", "-D", databaseDir, "-m", "fast", "-w", "-t", "10"], { windowsHide: true, timeout: 15_000, stdio: "ignore" }); } catch { /* Normal cleanup reports shutdown errors; this hook is a final process-exit guard. */ }
  };
  const stop = () => stopping ??= (async () => {
    const ending = Promise.allSettled(pools.map(pool => pool.end()));
    await Promise.race([ending, delay(5_000, undefined, { ref: false })]);
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      await runNative(binaries.pg_ctl, ["stop", "-D", databaseDir, "-m", "fast", "-w", "-t", "10"], 15_000);
      if (server.exitCode === null && server.signalCode === null) await new Promise<void>(resolve => server!.once("exit", () => resolve()));
    }
    const ended = await Promise.race([ending, delay(5_000, undefined, { ref: false })]);
    if (!ended) throw new Error("PostgreSQL test pools did not close after server shutdown; release every borrowed client in a finally block.");
    const failedPool = ended.find((result): result is PromiseRejectedResult => result.status === "rejected");
    process.removeListener("exit", stopAtExit);
    return failedPool;
  })();
  const close = () => closing ??= (async () => {
    const failedPool = await stop();
    const resolved = await realpath(directory);
    const relative = path.relative(tempRoot, resolved);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !path.basename(resolved).startsWith("automatecli-postgres-test-")) {
      throw new Error("Refused cleanup outside the owned PostgreSQL test directory.");
    }
    await rm(resolved, { recursive: true, force: true });
    if (failedPool) throw failedPool.reason;
  })();
  try {
    if (backup) {
      const source = await realpath(backup.databaseDir);
      const parent = path.dirname(source);
      if (path.dirname(parent) !== tempRoot || !path.basename(parent).startsWith("automatecli-postgres-test-") || path.basename(source) !== "cluster") {
        throw new Error("Refused backup outside an owned PostgreSQL test directory.");
      }
      try {
        await lstat(path.join(source, "postmaster.pid"));
        throw new Error("Stop PostgreSQL before taking its local physical backup.");
      } catch (error) { if ((error as { code?: string }).code !== "ENOENT") throw error; }
      await cp(source, databaseDir, { recursive: true, force: false, errorOnExist: true });
    } else {
      const passwordFile = path.join(directory, "init-password");
      await writeFile(passwordFile, `${password}\n`, { mode: 0o600, flag: "wx" });
      try {
        await runNative(binaries.initdb, ["-D", databaseDir, "--username=postgres", `--pwfile=${passwordFile}`, "--auth=scram-sha-256", "--encoding=UTF8", "--locale=C"], 45_000);
      } finally { await rm(passwordFile, { force: true }); }
    }
    server = spawn(binaries.postgres, ["-D", databaseDir, "-p", String(port), "-h", "127.0.0.1", "-c", "shared_buffers=16MB", "-c", "work_mem=1MB", "-c", "max_connections=24", "-c", "fsync=on"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    server.stdout!.on("data", capture);
    server.stderr!.on("data", capture);
    let spawnError: Error | undefined;
    server.once("error", error => { spawnError = error; });
    process.once("exit", stopAtExit);
    const adminPool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 1_000 });
    pools.push(adminPool);
    const deadline = Date.now() + 20_000;
    while (true) {
      if (spawnError) throw spawnError;
      if (server.exitCode !== null || server.signalCode !== null) throw new Error("PostgreSQL terminated before accepting connections.");
      try { await adminPool.query("SELECT 1"); break; } catch (error) {
        if (Date.now() >= deadline) throw new Error("PostgreSQL did not become ready within 20 seconds.", { cause: error });
        await delay(100);
      }
    }
    const version = String((await adminPool.query("SHOW server_version")).rows[0].server_version);
    return {
      adminPool,
      connectionString,
      databaseDir,
      version,
      async createRolePool(roleName, grantRole = "automatecli_app") {
        if (!/^[a-z][a-z0-9_]{0,40}$/.test(roleName)) throw new Error("Invalid integration-test role name.");
        if (!["automatecli_app", "automatecli_worker", "automatecli_secrets", "automatecli_artifacts", "automatecli_publisher", "automatecli_meter", "automatecli_runner", "automatecli_identity"].includes(grantRole)) throw new Error("Invalid integration-test role group.");
        const rolePassword = randomBytes(24).toString("hex");
        await adminPool.query(`CREATE ROLE "${roleName}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${rolePassword}'`);
        await adminPool.query(`GRANT ${grantRole} TO "${roleName}"`);
        const rolePool = new Pool({ host: "127.0.0.1", port, database: "postgres", user: roleName, password: rolePassword, max: 4, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 1_000 });
        pools.push(rolePool);
        return rolePool;
      },
      async stop() { const failure = await stop(); if (failure) throw failure.reason; }, close,
    };
  } catch (error) {
    try { await close(); } catch (cleanupError) { throw new AggregateError([error, cleanupError], "PostgreSQL integration setup and cleanup failed."); }
    const safeLogs = logs.join("\n").replaceAll(password, "[redacted]");
    throw new Error(`Real PostgreSQL integration setup failed: ${safeLogs}`, { cause: error });
  }
}

export const createTestPostgres = startTestPostgres;
