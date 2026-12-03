import { build } from "esbuild";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const output = new URL(".hosted-build/", root);
await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: { api: "server/hosted/index.ts", maintenance: "server/hosted/maintenance.ts", migrate: "server/persistence/postgres/migrate-cli.ts",
    "workspace-deletions": "server/persistence/postgres/workspace-deletions-cli.ts", backup: "server/hosted/backup-cli.ts", accounts: "server/persistence/postgres/accounts-cli.ts", publisher: "server/hosted/publisher.ts" },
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

// Hosted console: a standalone browser bundle served by the API. It never includes the local workbench.
const consoleOutput = new URL("console/", output), consoleAssets = new URL("assets/", consoleOutput);
await rm(consoleOutput, { recursive: true, force: true });
await mkdir(consoleAssets, { recursive: true });
const bundled = await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: { app: "src/hosted-console/main.tsx", fonts: "src/hosted-console/fonts.css" },
  outdir: fileURLToPath(consoleAssets),
  entryNames: "[name]-[hash]",
  assetNames: "[name]-[hash]",
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  jsx: "automatic",
  loader: { ".woff2": "file", ".woff": "file" },
  define: { "process.env.NODE_ENV": '"production"' },
  publicPath: "/console/assets",
  metafile: true,
  legalComments: "none",
});
const produced = Object.keys(bundled.metafile.outputs).map(file => file.split("/").pop());
const script = produced.find(name => /^app-.*\.js$/.test(name)), fonts = produced.find(name => /^fonts-.*\.css$/.test(name));
const stylesheet = fileURLToPath(new URL("src/hosted-console/console.css", root));
const css = (await postcss([tailwind({ base: fileURLToPath(root), optimize: { minify: true } })]).process(await readFile(stylesheet, "utf8"), { from: stylesheet })).css;
const app = `app-${createHash("sha256").update(css).digest("hex").slice(0, 12).toUpperCase()}.css`;
await writeFile(new URL(app, consoleAssets), css);
if (!script || !fonts) throw new Error("The hosted console bundle is incomplete.");
await writeFile(new URL("manifest.json", consoleOutput), JSON.stringify({ script, styles: [fonts, app] }));
