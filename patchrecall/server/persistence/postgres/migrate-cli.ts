import { Pool } from "pg";
import { migrateHostedDatabase } from "./migrate";

const connectionString = process.env.HOSTED_MIGRATION_DATABASE_URL;
if (!connectionString) {
  console.error("Set HOSTED_MIGRATION_DATABASE_URL to the separate privileged migration connection.");
  process.exitCode = 1;
} else {
  let pool: Pool | undefined;
  try {
    const url = new URL(connectionString);
    if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("Unsupported connection protocol");
    pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000 });
    console.log(JSON.stringify(await migrateHostedDatabase(pool)));
  } catch {
    console.error("Hosted migration failed. Check the privileged connection and compatible migration history.");
    process.exitCode = 1;
  } finally { await pool?.end(); }
}
