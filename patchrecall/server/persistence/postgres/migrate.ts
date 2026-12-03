import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

export const HOSTED_SCHEMA_VERSION = 20;
export const HOSTED_MIGRATIONS = Object.freeze([
  { version: 1, file: "001_identity_tenancy.sql" },
  { version: 2, file: "002_durable_dispatch.sql" },
  { version: 3, file: "003_scoped_secrets.sql" },
  { version: 4, file: "004_confirmed_artifacts.sql" },
  { version: 5, file: "005_scoped_publication.sql" },
  { version: 6, file: "006_usage_metering.sql" },
  { version: 7, file: "007_runner_enrollment.sql" },
  { version: 8, file: "008_runner_dispatch.sql" },
  { version: 9, file: "009_runner_presence.sql" },
  { version: 10, file: "010_runner_artifact_authority.sql" },
  { version: 11, file: "011_workspace_directory.sql" },
  { version: 12, file: "012_workspace_usage.sql" },
  { version: 13, file: "013_workspace_deletion.sql" },
  { version: 14, file: "014_workspace_purge.sql" },
  { version: 15, file: "015_deletion_journal.sql" },
  { version: 16, file: "016_artifact_retention.sql" },
  { version: 17, file: "017_runner_presence_after_deletion.sql" },
  { version: 18, file: "018_budget_monitoring.sql" },
  { version: 19, file: "019_publication_monitoring.sql" },
  { version: 20, file: "020_verified_sessions.sql" },
]);
function pinnedMigrations() {
  return Promise.all(HOSTED_MIGRATIONS.map(async migration => {
    const sql = await readFile(new URL(`./${migration.file}`, import.meta.url), "utf8");
    return { ...migration, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  }));
}
async function appliedMigrations(client: PoolClient, migrations: Awaited<ReturnType<typeof pinnedMigrations>>) {
  const existing = await client.query<{ version: number; checksum: string }>("SELECT version, checksum FROM public.automatecli_migrations ORDER BY version");
  if (existing.rows.some((row, index) => row.version !== index + 1 || !migrations[index] || migrations[index].version !== row.version || migrations[index].checksum !== row.checksum)) {
    throw Error("Hosted migration history does not match this release. Restore the compatible source before migration.");
  }
  return existing.rows.length;
}
export async function assertHostedMigrationHistory(client: PoolClient) {
  const migrations = await pinnedMigrations();
  if (await appliedMigrations(client, migrations) !== migrations.length) throw Error("The recovered database must apply all compatible migrations.");
}

/** Requires a separate privileged migration connection. Never called by API startup. */
export async function migrateHostedDatabase(pool: Pool): Promise<{ version: number; applied: boolean; checksum: string }> {
  const migrations = await pinnedMigrations();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(193870124, 1)");
    await client.query("CREATE TABLE IF NOT EXISTS public.automatecli_migrations (version integer PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())");
    await client.query("REVOKE ALL ON public.automatecli_migrations FROM PUBLIC");
    const existing = await appliedMigrations(client, migrations);
    const applied = existing < migrations.length;
    for (const migration of migrations.slice(existing)) {
      await client.query(migration.sql);
      await client.query("INSERT INTO public.automatecli_migrations(version, checksum) VALUES ($1, $2)", [migration.version, migration.checksum]);
    }
    await client.query("COMMIT");
    return { version: HOSTED_SCHEMA_VERSION, applied, checksum: migrations.at(-1)!.checksum };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

