import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const engines = path.join(root, ".engines");
mkdirSync(engines, { recursive: true });

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    shell: false,
    windowsHide: true,
    timeout: 900_000,
    env: {
      ...process.env,
      UV_CONCURRENT_DOWNLOADS: process.env.UV_CONCURRENT_DOWNLOADS || "4",
      UV_HTTP_TIMEOUT: process.env.UV_HTTP_TIMEOUT || "60",
    },
  });
  if (result.error || result.status !== 0) {
    throw new Error(result.error?.message || `${command} exited with code ${result.status}`);
  }
}

function python(name) {
  return path.join(engines, name, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
}

console.log("Installing isolated upstream engines. This downloads Python packages and the Greptile CLI; it does not request reviews or model inference.");
run("uv", ["python", "install", "3.12"]);
for (const [name, ...requirements] of [
  ["aider", "aider-chat==0.86.2"],
  ["graphiti", "graphiti-core[google-genai]==0.31.1", "pyasn1==0.6.5"],
]) {
  if (!existsSync(python(name))) run("uv", ["venv", "--python", "3.12", path.join(engines, name)]);
  run("uv", ["pip", "install", "--python", python(name), ...requirements]);
}

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run this script with npm run setup:engines so npm's executable path is available.");
run(process.execPath, [npmCli, "install", "--prefix", path.join(engines, "greptile"), "--no-audit", "--no-fund", "greptile@3.6.2"]);

const packageRoot = path.join(engines, "greptile", "node_modules", "greptile");
const pkg = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8"));
const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin.greptile;
const overrides = {
  aider: { command: python("aider"), args: ["-m", "aider"] },
  python: { command: python("graphiti"), args: [] },
  greptile: { command: process.execPath, args: [path.join(packageRoot, bin)] },
};

writeFileSync(path.join(engines, "commands.json"), JSON.stringify(overrides, null, 2));

const dataDir = process.env.PATCHRECALL_DATA_DIR ? path.resolve(process.env.PATCHRECALL_DATA_DIR) : path.join(root, ".patchrecall");
const stateFile = path.join(dataDir, "state.json");
if (existsSync(stateFile)) {
  try {
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    if (state && typeof state === "object" && state.settings) {
      Object.assign(state.settings, overrides);
      const temp = path.join(dataDir, `state-installer-${Date.now()}.tmp`);
      writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
      renameSync(temp, stateFile);
    }
  } catch (err) {
    console.warn("Could not update state.json directly; overrides saved to commands.json:", err.message);
  }
}

console.log("Engines installed. Restart PatchRecall to load the executable paths. Authenticate Greptile with:");
console.log(`${JSON.stringify(overrides.greptile.command)} ${overrides.greptile.args.map((value) => JSON.stringify(value)).join(" ")} login`);
