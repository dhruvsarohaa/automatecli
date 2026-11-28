import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { z } from "zod";
import { purgeWorkspace } from "./workspace-purge";
import { DeletionJournal, deletionManifest, deletionRecord } from "./deletion-journal";

async function main() {
  const [action, target, confirmation, ...extra] = process.argv.slice(2);
  const exportManifest = action === "export" && target === undefined;
  const replayManifest = action === "replay" && Boolean(target) && confirmation === undefined;
  const syncJournal = action === "sync-journal" && target === undefined;
  const replayJournal = action === "replay-journal" && target === undefined;
  const purge = action === "purge" && z.uuid().safeParse(target).success && confirmation === "--services-stopped";
  if (extra.length || (!exportManifest && !replayManifest && !syncJournal && !replayJournal && !purge)) throw Error("Invalid workspace lifecycle command.");
  const connectionString = process.env.HOSTED_MIGRATION_DATABASE_URL;
  if (!connectionString) throw Error("A privileged lifecycle database URL is required.");
  const journal = syncJournal || replayJournal ? new DeletionJournal(process.env.HOSTED_DELETION_JOURNAL_DIRECTORY ?? "") : undefined;
  const input = replayManifest && target ? deletionManifest.parse(JSON.parse(await readFile(target, "utf8"))).records
    : replayJournal ? await journal!.entries() : undefined;
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5_000 });
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE automatecli_control");
      await client.query("SET LOCAL statement_timeout = '10s'");
      await client.query("SET LOCAL lock_timeout = '5s'");
      if (purge) {
        const result = await purgeWorkspace(client, target, process.env.HOSTED_RUNNER_ARTIFACT_DIRECTORY);
        await client.query("COMMIT");
        process.stdout.write(JSON.stringify(result) + "\n");
      } else if (!input) {
        const { rows } = await client.query(`SELECT workspace_id AS "workspaceId", tenant_id AS "tenantId",
          requested_by AS "requestedBy",requested_at AS "requestedAt" FROM automatecli.workspace_deletions ORDER BY workspace_id`);
        await client.query("COMMIT");
        if (syncJournal) {
          for (const row of rows) await journal!.record(deletionRecord.parse({ ...row, requestedAt: row.requestedAt.toISOString() }));
          process.stdout.write(JSON.stringify({ replicated: rows.length }) + "\n");
        } else process.stdout.write(JSON.stringify({ schemaVersion: 1, records: rows }) + "\n");
      } else {
        // Lock in workspace order for concurrent idempotent replays.
        for (const entry of [...input].sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))) {
          await client.query("SELECT automatecli.apply_workspace_deletion($1,$2,$3,$4)", [entry.workspaceId, entry.tenantId, entry.requestedBy, entry.requestedAt]);
        }
        await client.query("COMMIT");
        process.stdout.write(JSON.stringify({ replayed: input.length }) + "\n");
      }
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  } finally { await pool.end(); }
}

main().catch(() => {
  process.stderr.write("Workspace lifecycle operation failed. Check the command, privileged database access, scope and pending reconciliation. Purge requires --services-stopped.\n");
  process.exitCode = 1;
});
