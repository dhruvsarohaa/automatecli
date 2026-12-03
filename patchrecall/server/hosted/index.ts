import { createServer } from "node:http";
import { Pool } from "pg";
import { isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { ConsoleSite, type ConsoleIdentityConfig } from "./console-site";
import { createLivePublication, livePublicationConfiguration } from "./publication/live";
import { PostgresPersistence, PostgresSessionRegistry } from "../persistence/postgres";
import { DeletionJournal } from "../persistence/postgres/deletion-journal";
import { HostedApi } from "./api";
import { Auth0AccessTokenProvider, AuthenticationError, HttpIntrospectionProvider, verifiedSessionIdentity, type IdentityProvider } from "./auth";
import { configureAlerts, hostedEvent } from "./operations";
import { alertSinkFromEnvironment } from "./alerts";
import { RunnerApi } from "./runner-api";
import { PostgresDispatcher } from "../dispatch";
import { ArtifactCoordinator } from "./artifacts/coordinator";
import { LocalPrivateArtifactProvider } from "./artifacts/provider";

function required(environment: NodeJS.ProcessEnv, key: string): string {
  const value = environment[key];
  if (!value?.trim()) throw Error(`Missing hosted configuration: ${key}`);
  return value;
}

export async function startHostedServer(environment: NodeJS.ProcessEnv = process.env) {
  const selectedHost = environment.HOSTED_HOST || "127.0.0.1";
  const hostname = selectedHost === "localhost" ? "127.0.0.1" : selectedHost;
  // The origin is an authorization setting, not TLS on this node:http socket.
  // External listeners remain disabled until the deployment transport is qualified.
  if (!["127.0.0.1", "::1"].includes(hostname)) throw Error("The hosted metadata foundation requires a loopback listener until TLS deployment is qualified.");
  const port = Number(environment.HOSTED_PORT || "3001");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw Error("Invalid HOSTED_PORT.");
  const origin = new URL(required(environment, "HOSTED_PUBLIC_ORIGIN"));
  if (origin.protocol !== "https:" && !(origin.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) && ["127.0.0.1", "localhost", "::1"].includes(hostname))) throw Error("Hosted network access requires HTTPS at the configured public origin.");
  if (environment.HOSTED_RUNNER_DISPATCH_DATABASE_URL && !environment.HOSTED_RUNNER_DATABASE_URL) throw Error("Runner dispatch requires a runner enrollment login.");
  const artifactDatabase = environment.HOSTED_RUNNER_ARTIFACT_DATABASE_URL;
  const artifactDirectory = environment.HOSTED_RUNNER_ARTIFACT_DIRECTORY;
  if ((artifactDatabase || artifactDirectory) && (!artifactDatabase?.trim() || !artifactDirectory || !isAbsolute(artifactDirectory) || !environment.HOSTED_RUNNER_DISPATCH_DATABASE_URL)) {
    throw Error("Runner artifacts require dispatch, a dedicated artifact login and an absolute private directory.");
  }
  const alerts = alertSinkFromEnvironment(environment, "api");
  configureAlerts(alerts);
  const identityMode = environment.HOSTED_IDENTITY_MODE || "introspection";
  if (!["introspection", "auth0"].includes(identityMode)) throw Error("HOSTED_IDENTITY_MODE must be introspection or auth0.");
  let sessionRegistry: PostgresSessionRegistry | undefined;
  let consoleIdentity: ConsoleIdentityConfig = { mode: "token" };
  let verifier: IdentityProvider;
  if (identityMode === "auth0") {
    const auth0 = new Auth0AccessTokenProvider({
      domain: required(environment, "HOSTED_AUTH0_DOMAIN"),
      audience: required(environment, "HOSTED_IDENTITY_AUDIENCE"),
      sessionClaim: required(environment, "HOSTED_AUTH0_SESSION_CLAIM"),
      maxTokenSeconds: Number(environment.HOSTED_IDENTITY_MAX_TOKEN_SECONDS || "600"),
      timeoutMs: 5_000,
    });
    const identityDatabase = required(environment, "HOSTED_IDENTITY_DATABASE_URL");
    consoleIdentity = { mode: "auth0", domain: environment.HOSTED_AUTH0_DOMAIN!.toLowerCase(), clientId: required(environment, "HOSTED_AUTH0_CLIENT_ID"), audience: environment.HOSTED_IDENTITY_AUDIENCE! };
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(consoleIdentity.clientId)) throw Error("HOSTED_AUTH0_CLIENT_ID must be the console application's client ID.");
    // Every pool is created only after the last configuration check, so a refused startup leaves none open.
    required(environment, "HOSTED_DATABASE_URL");
    const identityPool = new Pool({ connectionString: identityDatabase, max: 4,
      connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000, statement_timeout: 5_000 });
    identityPool.on("error", () => hostedEvent("database_unavailable"));
    sessionRegistry = new PostgresSessionRegistry(identityPool);
    verifier = verifiedSessionIdentity(auth0, sessionRegistry);
  } else {
    verifier = new HttpIntrospectionProvider({
      endpoint: required(environment, "HOSTED_INTROSPECTION_ENDPOINT"),
      issuer: required(environment, "HOSTED_IDENTITY_ISSUER"),
      audience: required(environment, "HOSTED_IDENTITY_AUDIENCE"),
      clientId: required(environment, "HOSTED_IDENTITY_CLIENT_ID"),
      clientSecret: required(environment, "HOSTED_IDENTITY_CLIENT_SECRET"),
      timeoutMs: 5_000,
    });
  }
  const identity: IdentityProvider = { async verify(token) {
    const startedAt = performance.now();
    let status: 200 | 401 | 503 = 200;
    try { return await verifier.verify(token); }
    catch (error) {
      status = error instanceof AuthenticationError ? error.status : 503;
      throw error;
    } finally {
      hostedEvent("identity_verification", { status, durationMs: Math.round(performance.now() - startedAt) });
    }
  } };
  const pool = new Pool({ connectionString: required(environment, "HOSTED_DATABASE_URL"), max: 8, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000 });
  pool.on("error", () => hostedEvent("database_unavailable"));
  const runnerPool = environment.HOSTED_RUNNER_DATABASE_URL ? new Pool({ connectionString: environment.HOSTED_RUNNER_DATABASE_URL, max: 4,
    connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000, statement_timeout: 8_000, lock_timeout: 4_000 }) : undefined;
  const dispatchPool = environment.HOSTED_RUNNER_DISPATCH_DATABASE_URL ? new Pool({ connectionString: environment.HOSTED_RUNNER_DISPATCH_DATABASE_URL, max: 4,
    connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000 }) : undefined;
  runnerPool?.on("error", () => hostedEvent("database_unavailable"));
  dispatchPool?.on("error", () => hostedEvent("database_unavailable"));
  const artifactPool = artifactDatabase ? new Pool({ connectionString: artifactDatabase, max: 4, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000 }) : undefined;
  artifactPool?.on("error", () => hostedEvent("database_unavailable"));
  let publisherPool: Pool | undefined;
  const closePools = () => Promise.all([pool.end(), runnerPool?.end(), dispatchPool?.end(), artifactPool?.end(), sessionRegistry?.close(), publisherPool?.end()]);
  try {
    const journalPath = environment.HOSTED_DELETION_JOURNAL_DIRECTORY;
    const journal = journalPath === undefined ? undefined : new DeletionJournal(journalPath);
    const persistence = new PostgresPersistence(pool, journal ? receipt => journal.record(receipt) : undefined);
    await persistence.assertApplicationRole();
    await sessionRegistry?.assertIdentityRole();
    if (journal) await persistence.assertDeletionJournalCurrent(await journal.entries());
    const artifacts = artifactPool && artifactDirectory ? new ArtifactCoordinator(artifactPool, new LocalPrivateArtifactProvider(artifactDirectory)) : undefined;
    const dispatcher = dispatchPool ? new PostgresDispatcher(dispatchPool, artifacts ? { resolveArtifacts: claim => artifacts.resolveCompleted(claim) } : undefined) : undefined;
    const runner = runnerPool ? await RunnerApi.connect(runnerPool, origin.href, dispatcher, artifacts) : undefined;
    // Live GitHub publication is opt-in and needs the private publisher login and the artifact store.
    const publicationSettings = livePublicationConfiguration(environment);
    let publication;
    if (publicationSettings) {
      if (!artifacts) throw Error("Live publication requires the runner artifact store.");
      publisherPool = new Pool({ connectionString: required(environment, "HOSTED_PUBLISHER_DATABASE_URL"), max: 4, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000, statement_timeout: 15_000 });
      publisherPool.on("error", () => hostedEvent("database_unavailable"));
      const live = await createLivePublication(publicationSettings, publisherPool, artifacts);
      await live.grants.assertServiceRole();
      publication = live.publication;
    }
    const api = new HostedApi(persistence, identity, origin.href, { runnerEnrollment: Boolean(runner), artifacts, publication });
    // The console bundle sits next to the compiled API; source runs without a build simply have no console.
    const consoleDirectory = environment.HOSTED_CONSOLE_DIRECTORY || fileURLToPath(new URL("./console/", import.meta.url));
    const consoleSite = existsSync(consoleDirectory) ? await ConsoleSite.load(consoleDirectory, consoleIdentity) : undefined;
    const server = createServer((req, res) => {
      const startedAt = performance.now();
      res.once("finish", () => hostedEvent("api_response", { status: res.statusCode, durationMs: Math.round(performance.now() - startedAt) }));
      if (req.method === "GET" && (req.url === "/healthz/live" || req.url === "/healthz/ready")) {
        const send = (status: number) => {
          res.writeHead(status, { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" });
          res.end(status === 200 ? "ok\n" : "unavailable\n");
        };
        if (req.url === "/healthz/live") send(200);
        else {
          const probe = { text: "SELECT 1", query_timeout: 2_000 };
          void pool.query(probe).then(() => send(200), () => send(503));
        }
        return;
      }
      if (consoleSite?.handle(req, res)) return;
      if (runner && req.url?.startsWith("/runner/v1/")) void runner.handle(req, res);
      else void api.handle(req, res);
    });
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    server.keepAliveTimeout = 5_000;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, hostname, () => { server.off("error", reject); resolve(); });
    });
    let closing: Promise<void> | undefined;
    const close = () => closing ||= (async () => {
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeIdleConnections();
      });
      await closePools();
      await alerts?.flush();
    })();
    return { server, close };
  } catch (error) { await closePools(); throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const hosted = await startHostedServer();
    console.log("AutomateCLI hosted metadata foundation listening.");
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => {
      void hosted.close().then(() => { process.exitCode = 0; }, () => { console.error("Hosted shutdown failed."); process.exitCode = 1; });
    });
  } catch { console.error("Hosted startup refused. Check explicit hosted configuration, migration and restricted database role."); process.exitCode = 1; }
}
