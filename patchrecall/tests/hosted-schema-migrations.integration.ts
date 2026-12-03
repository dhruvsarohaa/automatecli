import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { startTestPostgres } from "./helpers/postgres";
import { migrateHostedDatabase, HOSTED_SCHEMA_VERSION, HOSTED_MIGRATIONS } from "../server/persistence/postgres/migrate";
import { PostgresPersistence } from "../server/persistence/postgres";
import { assertSensitiveRole } from "../server/hosted/sensitive-transaction";
import { PostgresDispatcher } from "../server/dispatch/dispatcher";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

test("append-only hosted migrations and restricted dispatch schema use real PostgreSQL", { timeout: 120_000 }, async t => {
  const database = await startTestPostgres();
  try {
    const pool = database.adminPool;
    const original = await readFile(new URL("../server/persistence/postgres/001_identity_tenancy.sql", import.meta.url), "utf8");
    await t.test("an already-applied version 1 upgrades without replacing its checksum or data", async () => {
      await pool.query("BEGIN");
      await pool.query(original);
      await pool.query("CREATE TABLE public.automatecli_migrations(version integer PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp())");
      await pool.query("INSERT INTO public.automatecli_migrations(version,checksum) VALUES(1,$1)", [sha256(original)]);
      await pool.query("INSERT INTO automatecli.tenants(id,name) VALUES($1,'Preserved version-1 tenant')", [randomUUID()]);
      await pool.query("COMMIT");
      const upgrade = await migrateHostedDatabase(pool);
      assert.equal(upgrade.version, HOSTED_SCHEMA_VERSION);
      assert.equal(upgrade.applied, true);
      const history = await pool.query("SELECT version,checksum FROM public.automatecli_migrations ORDER BY version");
      assert.deepEqual(history.rows.map(row => row.version), HOSTED_MIGRATIONS.map(migration => migration.version));
      assert.equal(history.rows[0].checksum, sha256(original));
      assert.equal((await pool.query("SELECT name FROM automatecli.tenants")).rows[0].name, "Preserved version-1 tenant");
    });
    await t.test("concurrent migration replay applies no duplicate schema or ledger entries", async () => {
      const results = await Promise.all([migrateHostedDatabase(pool), migrateHostedDatabase(pool)]);
      assert.deepEqual(results.map(result => result.applied), [false, false]);
      assert.equal((await pool.query("SELECT count(*)::integer AS count FROM public.automatecli_migrations")).rows[0].count, HOSTED_SCHEMA_VERSION);
    });
    await t.test("historical checksum drift is refused without changing history", async () => {
      await pool.query("UPDATE public.automatecli_migrations SET checksum='tampered' WHERE version=1");
      await assert.rejects(migrateHostedDatabase(pool), /history does not match/);
      assert.equal((await pool.query("SELECT checksum FROM public.automatecli_migrations WHERE version=1")).rows[0].checksum, "tampered");
      await pool.query("UPDATE public.automatecli_migrations SET checksum=$1 WHERE version=1", [sha256(original)]);
    });
    await t.test("migration gaps and future versions are refused", async () => {
      await pool.query("BEGIN");
      await pool.query("DELETE FROM public.automatecli_migrations WHERE version=1");
      // Use another connection because migrate owns its own transaction.
      await pool.query("COMMIT");
      await assert.rejects(migrateHostedDatabase(pool), /history does not match/);
      await pool.query("INSERT INTO public.automatecli_migrations(version,checksum) VALUES(1,$1)", [sha256(original)]);
      await pool.query("INSERT INTO public.automatecli_migrations(version,checksum) VALUES($1,'future')", [HOSTED_SCHEMA_VERSION + 1]);
      await assert.rejects(migrateHostedDatabase(pool), /history does not match/);
      await pool.query("DELETE FROM public.automatecli_migrations WHERE version=$1", [HOSTED_SCHEMA_VERSION + 1]);
    });
    await t.test("control helpers have non-login owners and explicit forced row policies", async () => {
      const functions = await pool.query("SELECT r.rolname,r.rolcanlogin,r.rolsuper,r.rolbypassrls FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner WHERE n.nspname='automatecli' AND p.proname IN ('submit_job','cancel_job','job_authority_current','worker_authority_current','lock_scheduling_settings')");
      assert.equal(functions.rows.length, 5);
      for (const row of functions.rows) assert.deepEqual(row, { rolname: "automatecli_control", rolcanlogin: false, rolsuper: false, rolbypassrls: false });
      const protectedTables = await pool.query("SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='automatecli' AND c.relname IN ('jobs','job_attempts','job_reservations','job_events','dispatch_outbox','project_execution_templates')");
      assert.equal(protectedTables.rows.length, 6);
      assert.ok(protectedTables.rows.every(row => row.relrowsecurity && row.relforcerowsecurity));
      assert.equal((await pool.query("SELECT has_schema_privilege('automatecli_control','automatecli','CREATE') AS allowed")).rows[0].allowed, false);
    });
    await t.test("API role cannot mutate queue authority, capacity, templates, attempts or event delivery", async () => {
      const app = await database.createRolePool("schema_test_app");
      for (const table of ["scheduling_settings", "scheduling_tenants", "dispatcher_workers", "project_execution_templates", "jobs", "job_attempts", "job_reservations", "job_events", "dispatch_outbox"]) {
        assert.equal((await pool.query("SELECT has_table_privilege('schema_test_app',$1,'INSERT,UPDATE,DELETE,TRUNCATE') AS allowed", [`automatecli.${table}`])).rows[0].allowed, false, table);
      }
      assert.equal((await app.query("SELECT count(*)::integer AS count FROM automatecli.jobs")).rows[0].count, 0);
      await assert.rejects(app.query("SELECT automatecli.lock_scheduling_settings()"), (error: unknown) => (error as { code: string }).code === "42501");
      await assert.rejects(app.query("SET ROLE automatecli_worker"), (error: unknown) => (error as { code: string }).code === "42501");
      await assert.rejects(app.query("SET ROLE automatecli_control"), (error: unknown) => (error as { code: string }).code === "42501");
    });
    await t.test("publisher authority is private, forced and separate from API and dispatch", async () => {
      const tables = ["publication_settings", "publication_installations", "publication_repository_grants", "publication_previews", "publication_approvals", "publication_operations", "publication_webhook_deliveries", "publication_repository_revocations", "publication_audit_events"];
      const publisher = await database.createRolePool("schema_test_publisher", "automatecli_publisher");
      const app = await database.createRolePool("schema_publication_app"), persistence = new PostgresPersistence(app);
      const worker = await database.createRolePool("schema_publication_worker", "automatecli_worker");
      await assertSensitiveRole(publisher, "automatecli_publisher", tables);
      await persistence.assertApplicationRole();
      const protectedTables = await pool.query("SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='automatecli' AND c.relname=ANY($1::text[]) AND c.relrowsecurity AND c.relforcerowsecurity", [tables]);
      assert.equal(protectedTables.rows[0].count, tables.length);
      for (const table of tables) {
        assert.equal((await pool.query("SELECT has_table_privilege('schema_publication_app',$1,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') OR has_any_column_privilege('schema_publication_app',$1,'INSERT') OR has_any_column_privilege('schema_publication_app',$1,'UPDATE') AS allowed", [`automatecli.${table}`])).rows[0].allowed, false, table);
      }
      for (const [table, column] of [["publication_repository_grants", "snapshot_json"], ["publication_previews", "input_json"], ["publication_approvals", "approval_json"], ["publication_operations", "intent_json"], ["publication_operations", "lease_id"], ["publication_repository_revocations", "repository_id"]]) {
        await pool.query(`GRANT SELECT(${column}) ON automatecli.${table} TO schema_publication_app`);
        try { await assert.rejects(persistence.assertApplicationRole()); }
        finally { await pool.query(`REVOKE SELECT(${column}) ON automatecli.${table} FROM schema_publication_app`); }
      }
      await pool.query("GRANT automatecli_publisher TO schema_publication_app");
      try { await assert.rejects(persistence.assertApplicationRole()); }
      finally { await pool.query("REVOKE automatecli_publisher FROM schema_publication_app"); }
      await pool.query("GRANT automatecli_publisher TO schema_publication_worker");
      try { await assert.rejects(new PostgresDispatcher(worker).assertWorkerRole()); }
      finally { await pool.query("REVOKE automatecli_publisher FROM schema_publication_worker"); }
      await pool.query("GRANT automatecli_app TO schema_test_publisher");
      try { await assert.rejects(assertSensitiveRole(publisher, "automatecli_publisher", tables)); }
      finally { await pool.query("REVOKE automatecli_app FROM schema_test_publisher"); }
      await assert.rejects(publisher.query("UPDATE automatecli.accounts SET disabled_at=clock_timestamp()"), (error: unknown) => (error as { code: string }).code === "42501");
      await assert.rejects(publisher.query("UPDATE automatecli.publication_operations SET intent_json='{}'"), (error: unknown) => (error as { code: string }).code === "42501");
    });
    t.diagnostic(`PostgreSQL ${database.version}; migration 001 remains immutable and is upgraded through append-only history.`);
  } finally { await database.close(); }
});
