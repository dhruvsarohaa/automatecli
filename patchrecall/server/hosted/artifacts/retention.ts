import type { Pool } from "pg";
import { assertSensitiveRole } from "../sensitive-transaction";
import type { LocalPrivateArtifactProvider } from "./provider";

type ExpiringArtifact = {
  artifact_id: string; object_key: string; sha256: string; bytes: string; store_identity: string | null;
};

export class ArtifactRetention {
  constructor(private readonly pool: Pool, private readonly provider: LocalPrivateArtifactProvider) {}

  async sweep(signal: AbortSignal) {
    await assertSensitiveRole(this.pool, "automatecli_artifacts", ["artifact_storage_budget", "artifact_transfers", "artifact_confirmations"]);
    const client = await this.pool.connect();
    let locked = false;
    let discard = false;
    let expired = 0;
    const failed: string[] = [];
    try {
      ({ rows: [{ locked }] } = await client.query("SELECT pg_try_advisory_lock(193870127,1) AS locked"));
      if (!locked) return { expired, failed: failed.length };
      const identity = await this.provider.storeIdentity();
      for (let index = 0; index < 16 && !signal.aborted; index++) {
        const { rows: [item] } = await client.query<ExpiringArtifact>("SELECT * FROM automatecli.prepare_artifact_expiration($1::uuid[])", [failed]);
        if (!item) break;
        try {
          signal.throwIfAborted();
          if (identity !== await this.provider.storeIdentity() || item.store_identity && item.store_identity !== identity) {
            throw Error("The private artifact directory changed during retention.");
          }
          if (!item.store_identity) {
            await this.provider.read({ objectKey: item.object_key, sha256: item.sha256, bytes: Number(item.bytes) }, signal);
            await client.query("SELECT automatecli.bind_artifact_expiration_store($1,$2)", [item.artifact_id, identity]);
          }
          signal.throwIfAborted();
          await this.provider.remove(item.object_key);
          if (identity !== await this.provider.storeIdentity()) throw Error("The private artifact directory changed during retention.");
          const { rows: [result] } = await client.query("SELECT automatecli.finish_artifact_expiration($1,$2,$3) AS removed", [item.artifact_id, item.object_key, identity]);
          if (!result.removed) throw Error("Artifact retention could not confirm quota release.");
          expired++;
        } catch {
          if (!signal.aborted) failed.push(item.artifact_id);
        }
      }
      return { expired, failed: failed.length };
    } finally {
      try { if (locked) await client.query("SELECT pg_advisory_unlock(193870127,1)"); }
      catch { discard = true; }
      client.release(discard);
    }
  }
}
