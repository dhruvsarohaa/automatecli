# Scheduled expiry for managed local backups

The local backup tool can register a cold bundle for 35-day retention. The operator selects a private managed directory and enables its existing hosted maintenance process or runs a single sweep. Registration binds the creation time, filesystem identity and manifest digest. The sweep checks the bundle before moving it out of the restore path. It validates the remaining files on retry, so an interruption can resume without touching unexpected data. Unregistered manual copies and the independent deletion journal remain available. [Backup and expiry commands](../../patchrecall/server/hosted/README.md#local-cold-backup-and-restore)

The focused tests verified the exact cutoff, safe retry after partial removal, and refusal of changed metadata, changed bytes and a replacement directory. The compiled production maintenance command removed a disposable aged bundle and reported one expiration. All 16 focused retention, artifact and cold-restore tests passed, along with typecheck. All removal tests used disposable fixtures.

The work used the ₹0 operating cap. Automatic backup creation, off-site copies, managed failover and production recovery objectives remain open.
