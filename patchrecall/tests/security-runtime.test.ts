import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SecurityScanService, findingCheck } from "../server/security-scan";
import { findingBaselineProblem, findingCandidateProblem } from "../server/security-evidence";
import { executeProject } from "../server/project-execution";
import type { Project, CheckResult } from "../server/types";

const report = JSON.stringify({ auditReportVersion: 2, vulnerabilities: { vulnerable: { name: "vulnerable", severity: "high", range: "<2.0.0", via: [{ source: 1, name: "vulnerable", title: "Fixture vulnerability", severity: "high", range: "<2.0.0" }], fixAvailable: true } } });
const manifest = JSON.stringify({ name: "fixture", dependencies: { vulnerable: "*" } });
const lock = (version: string) => JSON.stringify({ name: "fixture", lockfileVersion: 3, packages: { "": { name: "fixture", dependencies: { vulnerable: "*" } }, "node_modules/vulnerable": { version } } });
async function fixture(t: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), "security-runtime-")), repo = path.join(directory, "repo"), data = path.join(directory, "data");
  await mkdir(repo); await writeFile(path.join(repo, "package.json"), manifest); await writeFile(path.join(repo, "package-lock.json"), lock("1.0.0"));
  const project: Project = { id: "runtime-fixture", name: "Fixture", namespace: "fixture", path: repo, baseBranch: "main", createdAt: new Date().toISOString(), language: "TypeScript", setup: [], checks: [] };
  const scan = await new SecurityScanService(data, async () => ({ code: 1, stdout: report, output: report, scannerVersion: "fixture" })).scan(project);
  const command = findingCheck(scan, project, "vulnerable")!;
  t.after(async () => { assert.equal(path.dirname(directory), tmpdir()); await rm(directory, { recursive: true, force: true }); });
  return { directory, repo, project, command };
}
test("executeProject keeps host capability files alive until the offline checker exits and leaves source untouched", async t => {
  const f = await fixture(t), originalManifest = await readFile(path.join(f.repo, "package.json")), originalLock = await readFile(path.join(f.repo, "package-lock.json"));
  const result = await executeProject(f.command, f.project, f.repo);
  const baseline: CheckResult = { command: f.command, code: result.code, output: result.output, at: new Date().toISOString() };
  assert.equal(result.code, 1, result.output); assert.equal(findingBaselineProblem(baseline), undefined);
  assert.deepEqual(await readFile(path.join(f.repo, "package.json")), originalManifest);
  assert.deepEqual(await readFile(path.join(f.repo, "package-lock.json")), originalLock);
  await writeFile(path.join(f.repo, "package-lock.json"), lock("2.0.0"));
  const candidate = await executeProject(f.command, f.project, f.repo);
  assert.equal(candidate.code, 0, candidate.output);
  assert.equal(findingCandidateProblem({ command: f.command, code: candidate.code, output: candidate.output, at: new Date().toISOString() }), undefined);
});

/** A command stand-in, not a Docker engine: captures bind/command arguments and runs the portable files with local Node. */
async function dockerStandIn(directory: string) {
  const bin = path.join(directory, "bin"), log = path.join(directory, "docker-arguments.jsonl"), script = path.join(bin, "docker-stand-in.mjs");
  await mkdir(bin);
  const source = `import fs from 'node:fs'; import path from 'node:path'; import {spawnSync} from 'node:child_process';
const args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');
if(args[0]==='rm')process.exit(0);
const mounts=args.flatMap((arg,i)=>arg==='--mount'?[args[i+1]]:[]);
const fields=mounts.map(value=>Object.fromEntries(value.split(',').map(part=>{const i=part.indexOf('=');return i<0?[part,true]:[part.slice(0,i),part.slice(i+1)];})));
const capability=fields.find(item=>item.target==='/automatecli-capabilities');const workspace=fields.find(item=>item.target==='/workspace');
if(!capability?.readonly||!workspace)throw Error('Missing read-only capability mount');
const image=args.indexOf('fixture-image');if(image<0||args[image+1]!=='node')throw Error('Container did not use Node');
const paths=args.slice(image+2).map(value=>value.replace('/automatecli-capabilities',capability.source));
if(!paths.every(value=>fs.existsSync(value)))throw Error('Capability was removed before execution');
if(args.includes('fixture-fail'))process.exit(125);
const result=spawnSync(process.execPath,paths,{cwd:workspace.source,encoding:'utf8',env:{PATH:'',NODE_ENV:'test'}});
process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');process.exit(result.status??2);`;
  await writeFile(script, source);
  if (process.platform === "win32") await writeFile(path.join(bin, "docker.cmd"), `@"${process.execPath}" "${script}" %*\r\n`);
  else { const file = path.join(bin, "docker"); await writeFile(file, `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}' "$@"\n`); await chmod(file, 0o700); }
  return { bin, log };
}
test("Docker command stand-in verifies read-only capability mount, in-container paths and cleanup on success and failure", async t => {
  const f = await fixture(t), stub = await dockerStandIn(f.directory), originalPath = process.env.PATH;
  process.env.PATH = `${stub.bin}${path.delimiter}${originalPath || ""}`;
  try {
    const container = { ...f.project, runtime: { mode: "container" as const, image: "fixture-image", toolchain: "node", requirements: [], notes: [] } };
    const result = await executeProject(f.command, container, f.repo);
    assert.equal(result.code, 1, result.output);
    let calls: string[][] = (await readFile(stub.log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    const mountedDirectory = (args: string[]) => args.find(value => value.includes("target=/automatecli-capabilities"))!.match(/source=([^,]+)/)![1];
    const first = calls.find(args => args[0] === "run")!;
    assert.ok(first.includes("type=bind,source=" + mountedDirectory(first) + ",target=/automatecli-capabilities,readonly"));
    assert.deepEqual(first.slice(first.indexOf("fixture-image") + 1), ["node", "/automatecli-capabilities/audit-check.mjs", "/automatecli-capabilities/evidence.json"]);
    await assert.rejects(readFile(path.join(mountedDirectory(first), "audit-check.mjs")), /ENOENT/);
    await assert.rejects(executeProject({ ...f.command, args: [...f.command.args, "unexpected"] }, container, f.repo), /canonical checker command/);
    // Failure is injected through the stand-in, without changing the trusted command or its frozen input.
    await writeFile(path.join(stub.bin, "docker-stand-in.mjs"), (await readFile(path.join(stub.bin, "docker-stand-in.mjs"), "utf8")).replace("if(args.includes('fixture-fail'))", "if(true)"));
    const failed = await executeProject(f.command, container, f.repo);
    assert.equal(failed.code, 125);
    calls = (await readFile(stub.log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    const last = calls.filter(args => args[0] === "run").at(-1)!;
    await assert.rejects(readFile(path.join(mountedDirectory(last), "evidence.json")), /ENOENT/);
    assert.equal(await readFile(path.join(f.repo, "package.json"), "utf8"), manifest);
    assert.equal(await readFile(path.join(f.repo, "package-lock.json"), "utf8"), lock("1.0.0"));
  } finally { if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath; }
});
test("cancelled Docker command stand-in releases its external capability files after termination", async t => {
  const f = await fixture(t), stub = await dockerStandIn(f.directory), originalPath = process.env.PATH;
  const script = path.join(stub.bin, "docker-stand-in.mjs");
  await writeFile(script, (await readFile(script, "utf8")).replace("if(args.includes('fixture-fail'))process.exit(125);", "await new Promise(resolve=>setTimeout(resolve,30000));"));
  process.env.PATH = `${stub.bin}${path.delimiter}${originalPath || ""}`;
  try {
    const abort = new AbortController(), container = { ...f.project, runtime: { mode: "container" as const, image: "fixture-image", toolchain: "node", requirements: [], notes: [] } };
    const execution = executeProject(f.command, container, f.repo, { signal: abort.signal, timeoutMs: 10_000 });
    const rejected = assert.rejects(execution, /cancelled/i);
    let argumentsList: string[] | undefined;
    for (let attempt = 0; attempt < 200 && !argumentsList; attempt++) {
      const raw = await readFile(stub.log, "utf8").catch(() => "");
      argumentsList = raw.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).find(args => args[0] === "run");
      if (!argumentsList) await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.ok(argumentsList, "the stand-in began execution before cancellation");
    const directory = argumentsList.find(value => value.includes("target=/automatecli-capabilities"))!.match(/source=([^,]+)/)![1];
    abort.abort(); await rejected;
    await assert.rejects(readFile(path.join(directory, "evidence.json")), /ENOENT/);
    assert.equal(await readFile(path.join(f.repo, "package-lock.json"), "utf8"), lock("1.0.0"));
  } finally { if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath; }
});
