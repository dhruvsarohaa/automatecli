import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { ArtifactCoordinator } from "./artifacts/coordinator";
import { LocalPrivateArtifactProvider } from "./artifacts/provider";
import { alertSinkFromEnvironment } from "./alerts";
import { configureAlerts, hostedEvent } from "./operations";
import { createLivePublication, livePublicationConfiguration, LivePublisher } from "./publication/live";

function need(environment: NodeJS.ProcessEnv, key: string) { const value = environment[key]?.trim(); if (!value) throw Error(`Missing hosted configuration: ${key}`); return value; }

async function open(environment: NodeJS.ProcessEnv) {
  const configuration = livePublicationConfiguration(environment);
  if (!configuration) throw Error("Set HOSTED_PUBLICATION_LIVE=1 to enable the GitHub App publisher.");
  const pool = new Pool({ connectionString: need(environment, "HOSTED_PUBLISHER_DATABASE_URL"), max: 2, connectionTimeoutMillis: 5_000, statement_timeout: 15_000 });
  const artifactPool = new Pool({ connectionString: need(environment, "HOSTED_RUNNER_ARTIFACT_DATABASE_URL"), max: 2, connectionTimeoutMillis: 5_000, statement_timeout: 15_000 });
  pool.on("error", () => hostedEvent("database_unavailable"));
  artifactPool.on("error", () => hostedEvent("database_unavailable"));
  const bytes = new LocalPrivateArtifactProvider(need(environment, "HOSTED_RUNNER_ARTIFACT_DIRECTORY"));
  const artifacts = new ArtifactCoordinator(artifactPool, bytes);
  try {
    const live = await createLivePublication(configuration, pool, artifacts);
    await live.grants.assertServiceRole();
    return { configuration, pool, artifacts, bytes, live, close: () => Promise.all([pool.end(), artifactPool.end()]) };
  } catch (error) { await Promise.all([pool.end(), artifactPool.end()]); throw error; }
}

/** Operator command: binds one registered GitHub repository to a project so its owners can prepare draft PRs. */
export async function registerRepository(environment: NodeJS.ProcessEnv, options: { workspace: string; project: string; repository: string }) {
  const context = await open(environment);
  try {
    const registration = context.live.connection.registration(options.repository);
    const installation = await context.live.connection.installation(registration.installationId);
    const { rows: [project] } = await context.pool.query("SELECT tenant_id FROM automatecli.projects WHERE workspace_id=$1 AND id=$2", [options.workspace, options.project]);
    if (!project) throw Error("The project does not exist in that workspace.");
    const grantId = await context.live.grants.configure({ tenantId: project.tenant_id, workspaceId: options.workspace, installationId: registration.installationId, accountId: installation.accountId,
      repositoryIds: [options.repository], privateRepositoriesQualified: false, thirdPartyForksQualified: false }, options.project, options.repository);
    return { grantId, repositoryId: options.repository, headRef: registration.headRef };
  } finally { await context.close(); }
}

export async function runPublisher(environment: NodeJS.ProcessEnv, signal: AbortSignal, once = false) {
  const alerts = alertSinkFromEnvironment(environment, "publisher");
  configureAlerts(alerts);
  const seconds = Number(environment.HOSTED_PUBLISHER_SWEEP_SECONDS ?? 10);
  if (!Number.isInteger(seconds) || seconds < 2 || seconds > 300) throw Error("Invalid publisher sweep interval.");
  const context = await open(environment);
  const publisher = new LivePublisher(context.live, context.pool, context.artifacts, context.bytes, context.configuration.storeDirectory, `publisher-${randomUUID()}`);
  try {
    while (!signal.aborted) {
      try {
        const { completed, failed } = await publisher.sweep(signal);
        if (completed) hostedEvent("publications_completed", { count: completed });
        if (failed) hostedEvent("publication_failure", { count: failed });
      } catch (error) {
        if (once) throw error;
        hostedEvent("publication_failure");
      }
      if (once) return;
      try { await delay(seconds * 1_000, undefined, { signal }); } catch (error) { if (!signal.aborted) throw error; }
    }
  } finally { await context.close(); await alerts?.flush(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command = "run", ...rest] = process.argv.slice(2);
  try {
    if (command === "register") {
      const options: Record<string, string> = {};
      for (let index = 0; index < rest.length; index += 2) options[rest[index]?.replace(/^--/, "")] = rest[index + 1];
      if (!options.workspace || !options.project || !options.repository) throw Error("Usage: publisher register --workspace <id> --project <id> --repository <GitHub repository ID>");
      console.log(JSON.stringify(await registerRepository(process.env, options as { workspace: string; project: string; repository: string }), null, 2));
    } else if (command === "run") {
      const shutdown = new AbortController();
      for (const name of ["SIGINT", "SIGTERM"] as const) process.once(name, () => shutdown.abort());
      await runPublisher(process.env, shutdown.signal, rest.includes("--once"));
    } else throw Error("Usage: publisher run [--once] | publisher register --workspace <id> --project <id> --repository <id>");
  } catch (error) {
    const message = (error as Error).message ?? "";
    console.error(/^(Missing hosted configuration|Usage:|Set HOSTED_|HOSTED_|The )/.test(message) ? message : "The publisher stopped. Check its database logins, artifact store and GitHub App settings.");
    process.exitCode = 1;
  }
}
