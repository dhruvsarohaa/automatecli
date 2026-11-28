import { build } from "esbuild";
import { copyFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const output = new URL(".hosted-build/", root);
await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: { api: "server/hosted/index.ts", maintenance: "server/hosted/maintenance.ts", migrate: "server/persistence/postgres/migrate-cli.ts",
    "workspace-deletions": "server/persistence/postgres/workspace-deletions-cli.ts", backup: "server/hosted/backup-cli.ts" },
  outdir: fileURLToPath(output),
  outExtension: { ".js": ".mjs" },
  bundle: true,
  packages: "external",
  format: "esm",
  platform: "node",
  target: "node24",
});
const migrations = new URL("server/persistence/postgres/", root);
const names = (await readdir(migrations)).filter(name => /^\d{3}_[a-z_]+\.sql$/.test(name));
await Promise.all(names.map(name => copyFile(new URL(name, migrations), new URL(name, output))));
