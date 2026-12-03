import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import type { PoolClient } from "pg";
import { LocalPrivateArtifactProvider } from "../../hosted/artifacts/provider";

type Inventory = {
  object_keys: string[]; complete_keys: string[]; already_purged: boolean; store_identity: string | null;
};

async function existingFile(filename: string) {
  try { return await lstat(filename, { bigint: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

async function store(directory: string | undefined) {
  if (!directory || !path.isAbsolute(directory)) throw Error("Purge requires the configured absolute private artifact directory.");
  const canonical = await realpath(directory);
  const declared = path.resolve(directory);
  const samePath = process.platform === "win32" ? declared.toLowerCase() === canonical.toLowerCase() : declared === canonical;
  const info = await lstat(declared, { bigint: true });
  if (!samePath || !info.isDirectory() || info.isSymbolicLink()) throw Error("Purge requires the original private artifact directory.");
  const identity = createHash("sha256").update(JSON.stringify([declared, info.dev.toString(), info.ino.toString()])).digest("hex");
  return { directory: declared, identity };
}

async function prepare(client: PoolClient, workspaceId: string) {
  const { rows: [inventory] } = await client.query<Inventory>("SELECT * FROM automatecli.prepare_workspace_purge($1)", [workspaceId]);
  return inventory;
}

/** The operator stops file producers first. A single session serializes purge
 * retries, and removal inventory remains in the database until completion. */
export async function purgeWorkspace(client: PoolClient, workspaceId: string, directory: string | undefined) {
  await client.query("SELECT pg_advisory_lock(193870126,hashtext($1::text))", [workspaceId]);
  let inventory = await prepare(client, workspaceId);
  if (inventory.already_purged) return { status: "local_purge_complete", removedObjects: 0 } as const;

  if (inventory.object_keys.length) {
    const bound = await store(directory);
    if (inventory.store_identity !== null && inventory.store_identity !== bound.identity) throw Error("The artifact directory differs from the first purge attempt.");
    if (!inventory.store_identity && inventory.complete_keys.length) {
      const { rows } = await client.query<{ object_key: string }>(`SELECT object_key FROM automatecli.artifacts
        WHERE workspace_id=$1 AND status='complete' AND object_key=ANY($2::text[])`, [workspaceId, inventory.complete_keys]);
      const known = await Promise.all(rows.map(row => existingFile(path.join(bound.directory, row.object_key.slice(5)))));
      if (known.length && known.every(file => file === undefined)) throw Error("The configured directory has none of the confirmed workspace files.");
    }
    // Persist the binding before irreversible file effects. A failed attempt
    // leaves the original inventory and directory binding available to retry.
    await client.query("SELECT automatecli.bind_workspace_purge_store($1,$2)", [workspaceId, bound.identity]);
    await client.query("COMMIT");
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE automatecli_control");
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query("SET LOCAL lock_timeout = '5s'");
    inventory = await prepare(client, workspaceId);
    const provider = new LocalPrivateArtifactProvider(bound.directory);
    for (const key of inventory.object_keys) {
      if ((await store(bound.directory)).identity !== inventory.store_identity) throw Error("Artifact directory identity changed during purge.");
      const id = key.slice(5);
      const locations = [path.join(bound.directory, id), path.join(bound.directory, `.upload-${id}`)];
      await provider.remove(key);
      if ((await Promise.all(locations.map(existingFile))).some(Boolean)) throw Error("An owned artifact remains after removal.");
    }
    if ((await store(bound.directory)).identity !== inventory.store_identity) throw Error("Artifact directory identity changed during purge.");
  }
  await client.query("SELECT automatecli.finish_workspace_purge($1,$2::text[])", [workspaceId, inventory.object_keys]);
  return { status: "local_purge_complete", removedObjects: inventory.object_keys.length } as const;
}
