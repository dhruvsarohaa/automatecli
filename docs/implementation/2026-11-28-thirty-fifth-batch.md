# Cold backup and verified local restore

The compiled hosted backup command snapshots the stopped PostgreSQL cluster and private artifact directory into one bundle. Its manifest lists relative paths, lengths and SHA-256 digests. Creation checks that the sources stayed stable. Verification refuses an unsealed or altered bundle, and restore requires a new directory. Backup failures emit a redacted operational event. [Backup commands and recovery order](../../patchrecall/server/hosted/README.md#local-cold-backup-and-restore)

The disposable Windows PostgreSQL 18.6 drill refused backup of an active cluster, refused an existing destination, and rejected a same-size byte change before creating a restore directory. The clean bundle booted separately. Recovered verification rejected a mismatched database directory and a deliberate byte change in the restored store. It checked migration history and confirmed artifact ownership, and counted legacy unconfirmed metadata separately. A restored database missing a journaled deletion failed verification. After replay, its deleted workspace was denied access and the unaffected workspace could still retrieve its original artifact.

The compiled backup and lifecycle commands passed the restore drill. All 22 focused artifact, migration and deletion tests passed. Typecheck passed. The work used the ₹0 operating cap.

The tool requires a clean PostgreSQL shutdown, quiesced hosted writers and the same PostgreSQL major release, platform and architecture. Scheduled backup expiry, off-site managed backups and production recovery targets remain open.
