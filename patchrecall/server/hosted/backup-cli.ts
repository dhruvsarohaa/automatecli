import { Pool } from "pg";
import { realpath } from "node:fs/promises";
import { createBackup, createManagedBackup, expireManagedBackups, verifyBackup } from "./backup";
import { hostedEvent } from "./operations";
import { LocalPrivateArtifactProvider } from "./artifacts/provider";
import { assertHostedMigrationHistory } from "../persistence/postgres/migrate";
import { DeletionJournal } from "../persistence/postgres/deletion-journal";

async function verifyRestoredArtifacts(cluster: string, directory: string) {
  const connectionString = process.env.HOSTED_MIGRATION_DATABASE_URL;
  if (!connectionString) throw Error("Recovery verification requires the privileged database connection.");
  const provider = new LocalPrivateArtifactProvider(directory);
  await provider.storeIdentity();
  const journalDirectory = process.env.HOSTED_DELETION_JOURNAL_DIRECTORY;
  const journal = journalDirectory === undefined ? undefined : await new DeletionJournal(journalDirectory).entries();
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5_000 });
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout='10s'");
      const { rows: [postgres] } = await client.query<{ path: string }>("SELECT current_setting('data_directory') AS path");
      if (await realpath(cluster) !== await realpath(postgres.path)) throw Error("The connection points to a different physical database.");
      await assertHostedMigrationHistory(client);
      await client.query("SET LOCAL ROLE automatecli_control");
      if (journal) {
        for (let offset = 0; offset < journal.length; offset += 250) {
          const { rows: [match] } = await client.query("SELECT automatecli.deletion_journal_current($1::jsonb) AS current", [JSON.stringify(journal.slice(offset, offset + 250))]);
          if (!match.current) throw Error("The recovered database is missing journaled deletion records.");
        }
      }
      const { rows: [state] } = await client.query(`SELECT EXISTS (
        SELECT 1 FROM automatecli.artifacts WHERE status='expiring'
        UNION ALL SELECT 1 FROM automatecli.workspace_deletions WHERE local_purged_at IS NULL AND purge_store_identity IS NOT NULL
      ) AS interrupted, EXISTS (
        SELECT 1 FROM automatecli.artifact_confirmations c WHERE NOT EXISTS (
          SELECT 1 FROM automatecli.artifacts a JOIN automatecli.artifact_transfers t ON t.id=c.transfer_id
          WHERE (c.tenant_id,c.workspace_id,c.project_id,c.run_id,c.artifact_id,c.object_key,c.sha256,c.bytes)=
            (a.tenant_id,a.workspace_id,a.project_id,a.run_id,a.id,a.object_key,a.sha256,a.bytes)
            AND a.status IN ('complete','expired') AND t.direction='upload'
            AND t.status=CASE WHEN a.status='complete' THEN 'complete' ELSE 'cleaned' END)
        UNION ALL SELECT 1 FROM automatecli.artifact_transfers t
          WHERE t.direction='upload' AND t.status='complete'
            AND NOT EXISTS (SELECT 1 FROM automatecli.artifact_confirmations c WHERE c.transfer_id=t.id)
      ) AS invalid, (
        SELECT count(*)::integer FROM automatecli.artifacts a WHERE a.status='complete'
          AND NOT EXISTS (SELECT 1 FROM automatecli.artifact_confirmations c
            WHERE (c.tenant_id,c.workspace_id,c.artifact_id)=(a.tenant_id,a.workspace_id,a.id))
      ) AS legacy_metadata`);
      if (state.interrupted || state.invalid) throw Error("The recovered artifact state requires reconciliation.");
      const { rows } = await client.query<{ objectKey: string; sha256: string; bytes: string }>(
        `SELECT c.object_key AS "objectKey",c.sha256,c.bytes FROM automatecli.artifact_confirmations c
          JOIN automatecli.artifacts a ON (c.tenant_id,c.workspace_id,c.artifact_id)=(a.tenant_id,a.workspace_id,a.id)
          WHERE a.status='complete' ORDER BY c.object_key`);
      for (const artifact of rows) await provider.read({ ...artifact, bytes: Number(artifact.bytes) });
      await client.query("COMMIT");
      return { confirmedArtifacts: rows.length, unconfirmedMetadata: Number(state.legacy_metadata) };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  } finally { await pool.end(); }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  let result: object;
  if (command === "create" && args.length === 4 && args[3] === "--services-stopped") {
    result = await createBackup(args[0], args[1], args[2]);
  } else if (command === "create-managed" && args.length === 4 && args[3] === "--services-stopped") {
    result = await createManagedBackup(args[0], args[1], args[2]);
  } else if (command === "expire" && args.length === 1) {
    const expiration = await expireManagedBackups(args[0]);
    result = expiration;
    if (expiration.failed) {
      hostedEvent("backup_failure", { count: expiration.failed });
      process.exitCode = 1;
    }
  } else if (command === "verify" && args.length === 1) {
    result = await verifyBackup(args[0]);
  } else if (command === "restore" && args.length === 2) {
    result = await verifyBackup(args[0], args[1]);
  } else if (command === "verify-restored" && args.length === 2) {
    result = await verifyRestoredArtifacts(args[0], args[1]);
  } else throw Error("Invalid backup command.");
  process.stdout.write(JSON.stringify(result) + "\n");
}

main().catch(() => {
  hostedEvent("backup_failure");
  process.stderr.write("Check backup command, inputs, hashes, journal replay and the cold recovery state. Create requires --services-stopped.\n");
  process.exitCode = 1;
});
