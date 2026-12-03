import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const root = new URL("../", import.meta.url);
const { values } = parseArgs({ options: { output: { type: "string" } } });
const output = values.output ? pathToFileURL(`${resolve(values.output)}${sep}`) : new URL(".runner-build/", root);
const release = JSON.parse(await readFile(new URL("cli/runner-release.json", root), "utf8"));
const options = { absWorkingDir: fileURLToPath(root), bundle: true, platform: "node", format: "esm", target: "node24" };
const runnerName = "runner.mjs", launcherName = "runner-launcher.mjs";
const checksums = await Promise.all([
  build({ ...options, entryPoints: ["cli/runner.ts"], outfile: fileURLToPath(new URL(runnerName, output)),
    banner: { js: `// AutomateCLI runner release ${JSON.stringify(release)}\nimport { createRequire as runnerCreateRequire } from 'node:module'; const require = runnerCreateRequire(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;` } }),
  build({ ...options, entryPoints: ["cli/runner-launcher.ts"], outfile: fileURLToPath(new URL(launcherName, output)) }),
].map(async (buildOutput, index) => {
  await buildOutput;
  const name = [runnerName, launcherName][index];
  const digest = createHash("sha256").update(await readFile(new URL(name, output))).digest("hex");
  return `${digest}  ${name}\n`;
}));
await writeFile(new URL("SHA256SUMS", output), checksums.join(""), "utf8");
