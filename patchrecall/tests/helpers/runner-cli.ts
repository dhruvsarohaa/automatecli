import { spawn, execFile } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

export function runnerCli(program: string, args: string[], input: string, profile: string, cert: string, timeoutMs = 75_000) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [program, ...args], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, NODE_TLS_REJECT_UNAUTHORIZED: "1", NODE_PATH: "", NODE_OPTIONS: "", USERPROFILE: profile, HOME: profile } });
    const timeout = setTimeout(() => child.kill(), timeoutMs);
    let stdout = "", stderr = "";
    child.stdout.on("data", data => { stdout += data; });
    child.stderr.on("data", data => { stderr += data; });
    child.stdin.on("error", () => {});
    child.on("error", error => { clearTimeout(timeout); reject(error); });
    child.on("close", code => { clearTimeout(timeout); resolve({ code, stdout, stderr }); });
    child.stdin.end(input);
  });
}

export async function installRunnerFixture(profile: string, cert: string) {
  const output = path.join(profile, "distribution");
  await promisify(execFile)(process.execPath, ["scripts/build-runner.mjs", "--output", output], { windowsHide: true, timeout: 30_000 });
  const launcher = path.join(output, "runner-launcher.mjs"), bundle = path.join(output, "runner.mjs");
  const [runner, launcherBytes, manifest] = await Promise.all([readFile(bundle), readFile(launcher), readFile(path.join(output, "SHA256SUMS"), "utf8")]);
  const digest = createHash("sha256").update(runner).digest("hex");
  const launcherDigest = createHash("sha256").update(launcherBytes).digest("hex");
  assert.equal(manifest, `${digest}  runner.mjs\n${launcherDigest}  runner-launcher.mjs\n`);
  const installation = await runnerCli(launcher, ["install", "--bundle", bundle, "--sha256", digest], "", profile, cert);
  assert.equal(installation.code, 0, installation.stderr);
  assert.equal(JSON.parse(installation.stdout).active.sha256, digest);
  return (args: string[], input = "", timeoutMs?: number, trustedCert = cert) => runnerCli(launcher, ["run", ...args], input, profile, trustedCert, timeoutMs);
}
